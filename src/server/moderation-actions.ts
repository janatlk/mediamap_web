"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { db } from "@/lib/db";
import { ATTACHMENT_KIND, REPORT_STATUS } from "@/lib/enums";
import { requireStaff } from "@/lib/guard";
import { editedComment } from "@/lib/public-comment";
import { applyBoxes, parseBoxes, redactAttachment } from "./redact";
import { notifyReporter, whatChanged } from "./report-notifications";
import { warmReport } from "./text-translation";
import { VIOLATION_SLUGS } from "@/lib/i18n";
import { KG_REGIONS } from "@/lib/regions";

// Решение по сообщению. Единственное место, где статус меняется.

type Decision = typeof REPORT_STATUS.APPROVED | typeof REPORT_STATUS.REJECTED;

/**
 * Вид нарушения из формы.
 *
 * Пустая строка значит «не менял» — тогда остаётся оценка модели. Всё, чего
 * нет в таксономии, отбрасываем молча: поле приходит по сети, и доверять
 * ему нельзя, даже когда рядом сидит свой же сотрудник.
 */
function readVerdict(raw: FormDataEntryValue | null): string | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  if (value === "unclear") return value;
  return (VIOLATION_SLUGS as readonly string[]).includes(value) ? value : null;
}

/**
 * Уверенность из формы: проценты снаружи, доля внутри.
 *
 * Процентами, потому что проверяющий читает на карточке «99%», а не «0.99»,
 * и вводить он будет то же самое число, которое видит.
 */
function readConfidence(raw: FormDataEntryValue | null): number | null {
  const value = String(raw ?? "").trim();
  if (!value) return null;

  const percent = Number(value.replace(",", "."));
  if (!Number.isFinite(percent)) return null;

  return Math.min(100, Math.max(0, percent)) / 100;
}

/** Область из формы. Пусто или чужое значение — области нет. */
function readRegion(raw: FormDataEntryValue | null): string | null {
  const value = String(raw ?? "").trim();
  return KG_REGIONS.some((region) => region.code === value) ? value : null;
}

/**
 * Вид нарушения, под которым случай стоит на сайте.
 *
 * Раньше это был вид, который выбрал заявитель, и решение проверяющего его
 * не меняло: в панели стояло «оставить: язык вражды», а на сайте случай
 * висел «дезинформацией», как отметил человек при подаче. Теперь сайт
 * показывает то, что подтвердил проверяющий: его вердикт, а если он не
 * менял — вердикт модели. «Не определён» вид не меняет.
 */
async function siteType(verdict: string | null, id: number): Promise<number | undefined> {
  const row = verdict ? null : await db.report.findUnique({ where: { id }, select: { aiVerdict: true } });
  const slug = verdict ?? row?.aiVerdict ?? null;
  if (!slug || !(VIOLATION_SLUGS as readonly string[]).includes(slug)) return undefined;
  const type = await db.violationType.findUnique({ where: { slug }, select: { id: true } });
  return type?.id;
}

/**
 * Правка текста ИИ проверяющим.
 *
 * Пишем, только если текст в поле поменяли: в поле стоит перевод, и
 * перезаписывать оригинал переводом без нужды незачем. Правка ложится в
 * ответ по виду, который выбрал заявитель, — его показывают заявителю и на
 * странице случая, — и в общий вывод.
 */
async function saveAiText(id: number, form: FormData): Promise<void> {
  if (!form.has("aiText")) return;
  const text = String(form.get("aiText") ?? "").trim();
  const was = String(form.get("aiTextWas") ?? "").trim();
  if (!text || text === was) return;

  const row = await db.report.findUnique({
    where: { id },
    select: { aiTypeChecks: true, violationType: { select: { slug: true } } },
  });
  if (!row) return;

  let checks: Record<string, { found: boolean; confidence: number; explanation: string }> = {};
  try {
    checks = row.aiTypeChecks ? JSON.parse(row.aiTypeChecks) : {};
  } catch {
    checks = {};
  }
  const slug = row.violationType.slug;
  checks[slug] = { found: checks[slug]?.found ?? false, confidence: checks[slug]?.confidence ?? 0, explanation: text };

  await db.report.update({
    where: { id },
    data: { aiTypeChecks: JSON.stringify(checks), aiSummary: text },
  });
}

/*
  Куда вернуться после решения.

  Раньше страница просто перерисовывалась: карточка молча исчезала из
  очереди, и проверяющий не знал, сохранилось ли, ушло ли на сайт и куда
  делось дело. Теперь возвращаемся в тот же список с пометкой, что сделано, —
  страница показывает это словами сверху. Страницу списка сбрасываем на
  первую: решённое дело в своих вкладках стоит теперь первым, а в очереди
  сверху и так следующее по важности.
*/
const LIST_STATUSES = new Set(["PENDING", "APPROVED", "REJECTED", "ALL"]);
type Done = "approved" | "rejected" | "saved" | "reopened";

function backToList(form: FormData, publicId: string | null, done: Done): never {
  const params = new URLSearchParams();
  const status = String(form.get("listStatus") ?? "");
  if (LIST_STATUSES.has(status)) params.set("status", status);
  const query = String(form.get("listQuery") ?? "").trim();
  if (query) params.set("q", query.slice(0, 200));
  params.set("done", done);
  if (publicId) params.set("n", publicId);
  redirect(`/admin?${params}`);
}

async function decide(form: FormData, decision: Decision) {
  // Проверка доступа здесь, а не только на странице: действие вызывается
  // по сети и своей страницей не защищено.
  const user = await requireStaff();

  const id = Number(form.get("id"));

  // Что было до правки — чтобы понять, есть ли о чём извещать заявителя.
  // Проверяющий сохраняет карточку по нескольку раз, поправляя заголовок,
  // и письмо на каждое нажатие было бы наказанием за аккуратность.
  const before = await db.report.findUnique({
    where: { id },
    select: { status: true, moderatorComment: true, aiConfidence: true, publicId: true, authorComment: true },
  });

  const note = String(form.get("note") ?? "");
  const headline = String(form.get("headline") ?? "");
  // Пояснение и заметка теперь одно поле, «Экспертное пояснение». Оно
  // пишется в заметку, а прежнее пояснение растворено в нём же.
  const merged = !form.has("summary");
  const summary = String(form.get("summary") ?? "").trim();
  // В поле уверенности стоит число ИИ. Оставили как есть — правки нет.
  let confidence = readConfidence(form.get("confidence"));
  if (
    confidence !== null &&
    before?.aiConfidence != null &&
    Math.round(confidence * 100) === Math.round(before.aiConfidence * 100)
  ) {
    confidence = null;
  }
  const verdict = readVerdict(form.get("verdict"));
  const violationTypeId = await siteType(verdict, id);

  // Публичный вариант рассказа. Поля в форме нет — не трогаем: пустота
  // здесь значит «не показывать», и принять за неё отсутствие нельзя.
  const publicComment = form.has("publicComment")
    ? editedComment(
        before?.authorComment ?? null,
        String(form.get("publicCommentWas") ?? ""),
        String(form.get("publicComment") ?? ""),
      )
    : undefined;

  await saveAiText(id, form);

  await db.report.update({
    where: { id },
    data: {
      status: decision,
      // Заголовок правится тут же, одной формой с решением: отдельная кнопка
      // «сохранить заголовок» означала бы, что о ней забудут.
      headline: headline.trim() || null,
      moderatorComment: note.trim() || null,
      // undefined Prisma пропускает: правки не было.
      publicComment,

      // Правки поверх модели. Оценку модели не трогаем — см. схему.
      reviewVerdict: verdict,
      ...(violationTypeId ? { violationTypeId } : {}),
      // Без области случай не встаёт на карту. Поле в форме показывает
      // текущее значение, так что пустое значит «области нет».
      ...(form.has("region") ? { regionCode: readRegion(form.get("region")) } : {}),
      reviewConfidence: confidence,
      reviewSummary: merged ? null : summary || null,

      reviewedById: user.id,
      reviewedAt: new Date(),
    },
  });

  // Письмо — после записи и только если решение вправду поменялось. Ошибку
  // почты notifyReporter гасит сам: решение уже принято, и падать из-за
  // неотправленного письма ему незачем.
  if (before) {
    await notifyReporter(
      id,
      whatChanged(before, { status: decision, moderatorComment: note.trim() || null }),
    );
  }

  // Заметку и пояснение проверяющий пишет по-русски, а читают их на трёх
  // языках. Переводим после ответа, а когда готово — пересобираем страницы,
  // чтобы перевод появился и в списках, где модель не спрашивают.
  after(async () => {
    await warmReport(id);
    revalidatePath("/", "layout");
  });

  // Публичные страницы собраны заранее — после решения их надо пересобрать,
  // иначе подтверждённый случай появится только через пять минут.
  revalidatePath("/", "layout");

  // Решение то же, что было, — значит, правили поля, а не судьбу дела.
  const done: Done =
    before?.status === decision ? "saved" : decision === REPORT_STATUS.APPROVED ? "approved" : "rejected";
  backToList(form, before?.publicId ?? null, done);
}

export async function approveReport(form: FormData): Promise<void> {
  await decide(form, REPORT_STATUS.APPROVED);
}

export async function rejectReport(form: FormData): Promise<void> {
  await decide(form, REPORT_STATUS.REJECTED);
}

/**
 * Отменить решение.
 *
 * Ошиблись кнопкой — не повод заводить сообщение заново. Отметки о проверке
 * стираем: иначе в журнале останется, будто дело рассмотрено, хотя оно снова
 * в очереди. Заметку модератора и его правки оставляем — они объясняют, что
 * случилось, и переписывать их заново после возврата незачем.
 */
export async function reopenReport(form: FormData): Promise<void> {
  await requireStaff();

  const report = await db.report.update({
    where: { id: Number(form.get("id")) },
    data: {
      status: REPORT_STATUS.PENDING,
      reviewedById: null,
      reviewedAt: null,
    },
    select: { publicId: true },
  });

  revalidatePath("/", "layout");
  backToList(form, report.publicId, "reopened");
}

/*
  Показывать ли приложенный файл на опубликованной странице случая.

  Решение поимённое, по каждому файлу, и по умолчанию — нет. Заявитель
  присылал снимок нам на проверку, а на снимке переписки бывает его
  собственное имя, номер телефона, список контактов. Согласие в форме
  сказано «без моих личных данных» — а снимок как раз ими и полон, и
  распространить то согласие на файлы значило бы прочитать его шире, чем
  человек его давал.

  Поэтому здесь ровно одно действие, и включает его человек, глядя на сам
  файл.
*/
export async function toggleAttachment(form: FormData): Promise<void> {
  await requireStaff();

  const id = String(form.get("id") ?? "");
  if (!id) return;

  const file = await db.attachment.findUnique({
    where: { id },
    select: { public: true, kind: true, redactBoxes: true },
  });
  if (!file) return;

  // Снимок открывают только разобранным на личные данные: если автоматика
  // до него ещё не дошла (старый файл, сбой), прогоняем её сейчас. Не
  // вышла и теперь — снимок всё равно не утечёт: сайт отдаёт посетителю
  // только разобранную версию.
  if (!file.public && file.kind === ATTACHMENT_KIND.IMAGE && file.redactBoxes === null) {
    await redactAttachment(id);
  }

  await db.attachment.update({ where: { id }, data: { public: !file.public } });

  // Тип «page», а не «layout»: без него панель уезжает на случайную
  // страницу из кэша маршрутизатора — на этом уже обжигались дважды.
  revalidatePath("/admin", "page");
  revalidatePath("/[lang]/cases/[id]", "page");
}

/*
  Ручная правка размытия: проверяющий добавил или убрал прямоугольники.
  Приходит JSON-список [x, y, ширина, высота] в пикселях снимка.
*/
export async function saveRedaction(form: FormData): Promise<void> {
  await requireStaff();
  const id = String(form.get("id") ?? "");
  const boxes = parseBoxes(String(form.get("boxes") ?? "[]")) ?? [];
  if (!id) return;
  await applyBoxes(id, boxes.slice(0, 200), "manual");
  revalidatePath("/admin", "page");
  revalidatePath("/[lang]/cases/[id]", "page");
}

/** Заново спросить автоматику — затирает и ручную правку. */
export async function rerunRedaction(form: FormData): Promise<void> {
  await requireStaff();
  const id = String(form.get("id") ?? "");
  if (!id) return;
  await redactAttachment(id, { force: true });
  revalidatePath("/admin", "page");
  revalidatePath("/[lang]/cases/[id]", "page");
}
