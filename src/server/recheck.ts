import { db } from "@/lib/db";
import { ATTACHMENT_KIND, REPORT_STATUS } from "@/lib/enums";
import type { ViolationSlug } from "@/lib/i18n";
import { assess } from "./ai-review";
import { recordCheck } from "./ai-journal";
import { answerFor, checksWithAnswer } from "./report-intake";
import { read } from "./storage";
import { warmReport } from "./text-translation";

/*
  Повторная проверка заявки моделью.

  Нужна в двух местах. Первое — после расшифровки QR-кода: она идёт в фоне
  уже после приёма, и без повтора модель отвечала «код не приложен», хотя
  сервис знал, куда он ведёт. Второе — перепроверка старых заявок после
  правки модели (декабрь 2026).

  Решение проверяющего, статус и вид на сайте не трогаем — только разбор
  ИИ и черновик заголовка. Заголовок рассмотренной заявки мог править
  человек, поэтому его меняем, только если он по-английски.
*/

const latinish = (text: string | null) =>
  !!text && (text.match(/[a-z]/gi) ?? []).length > (text.match(/[Ѐ-ӿ]/g) ?? []).length;

async function bytesOf(key: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of read(key)) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export type Rechecked = { verdict: string; headline: string | null; answer: string | null; basis: string };

export async function recheckReport(id: number): Promise<Rechecked | null> {
  const report = await db.report.findUnique({
    where: { id },
    include: {
      violationType: true,
      attachments: { where: { kind: ATTACHMENT_KIND.IMAGE }, orderBy: { createdAt: "asc" } },
    },
  });
  if (!report) return null;

  const first = report.attachments[0];
  const image = first && first.size <= 8 * 1024 * 1024
    ? { base64: (await bytesOf(first.key)).toString("base64"), mime: first.mime }
    : undefined;

  // Что сервис узнал о QR-кодах на снимках — к словам заявителя, отдельной
  // пометкой: это сведение для ответа, а не часть материала.
  const qr = report.attachments.map((item) => item.qrSummary).filter(Boolean);
  const story = report.authorComment ?? "";
  const question = qr.length
    ? `${story}\n\n[Сервис MediaMap расшифровал QR-код на снимке: ${qr.join("; ")}]`
    : story;

  const chosen = report.violationType.slug as ViolationSlug;
  const run = await assess({
    story: question,
    chosenType: chosen,
    hasLink: Boolean(report.mediaLink),
    link: report.mediaLink ?? undefined,
    image,
  });
  const result = run.assessment;
  if (result.source !== "model" || !result.details) return null;

  const keepHeadline =
    report.status !== REPORT_STATUS.PENDING && report.headline && !latinish(report.headline);
  const headline = keepHeadline ? report.headline : result.details.headline ?? report.headline;

  await db.report.update({
    where: { id },
    data: {
      headline,
      aiVerdict: result.verdict,
      aiConfidence: result.confidence,
      aiSummary: answerFor(result, chosen) || result.reasons.join(","),
      aiSource: result.source,
      aiCheckedAt: new Date(),
      aiTypeChecks: checksWithAnswer(result, chosen),
      aiExtractedText: result.details.extractedText || report.aiExtractedText,
      aiTerminology: result.details.terminology || null,
      aiMarkers: result.details.markers.length ? JSON.stringify(result.details.markers) : null,
      aiLaw: result.details.law ? JSON.stringify(result.details.law) : null,
      aiBasis: run.basis,
    },
  });
  await recordCheck(id, run, chosen);
  await warmReport(id);

  return { verdict: result.verdict, headline, answer: result.details.answer, basis: run.basis };
}
