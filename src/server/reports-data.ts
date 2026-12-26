import { after } from "next/server";

import { db } from "@/lib/db";
import { markersOf } from "@/lib/highlight";
import { REPORT_STATUS, type ReportStatus } from "@/lib/enums";
import { hostFromUrl } from "@/lib/format";
import { parseChecks } from "./case-data";
import type { TypeCheck } from "./ml-service";
import { translateTexts } from "./text-translation";

/*
  Список сообщений для панели.

  Раньше здесь была только очередь — непроверенное. Но проверяющему нужно
  видеть и то, что он уже решил: вернуться к вчерашнему делу, посмотреть, что
  отклонил коллега, найти сообщение по номеру. Поэтому фильтр, а не жёсткая
  выборка PENDING.
*/

/** Сколько показываем на странице. Больше сотни карточек никто не пролистает. */
export const PAGE_SIZE = 25;

export type ReportRow = {
  id: number;
  publicId: string;
  /** Личный ключ страницы «принято» — по нему открывается вид заявителя. */
  receiptToken: string | null;
  status: ReportStatus;
  /** Откуда пришло: site | telegram. */
  channel: string;
  headline: string | null;
  typeSlug: string;
  story: string | null;
  /** Публичный вариант рассказа. Null — не правили, пусто — не показывать. */
  publicStory: string | null;
  link: string | null;
  source: string | null;
  city: string | null;
  /** Область — по ней случай без координат ставится на карту. */
  regionCode: string | null;
  createdAt: Date;
  /** Когда произошло само нарушение. Пусто у сообщений до появления поля. */
  happenedAt: Date | null;
  reviewedAt: Date | null;
  reviewedBy: string | null;
  moderatorComment: string | null;

  aiVerdict: string | null;
  aiConfidence: number | null;
  aiSummary: string | null;
  aiSource: string | null;
  /** Правки проверяющего поверх оценки модели. Пусто — значит не менял. */
  reviewVerdict: string | null;
  reviewConfidence: number | null;
  reviewSummary: string | null;
  /** Текст, который модель списала с приложенной картинки. */
  aiExtractedText: string | null;
  /** Цитаты, за которые зацепилась модель. По ним же подсвечиваем текст. */
  markers: string[];
  /** Статья закона, под которую случай может подпадать. Null — не нашлось. */
  law: ReportLaw | null;
  /**
   * Есть ли в тексте некорректное слово о людях с инвалидностью. Сама
   * рекомендация — полный текст проекта из словаря, а не эта строка.
   */
  terminology: string | null;
  /**
   * Ответ модели по каждому виду в отдельности.
   *
   * Проверяющему это нужнее общего вердикта. Заявитель выбирает вид сам, и
   * на «цифровое мошенничество» надо отвечать про мошенничество — а общее
   * пояснение приходит от той головы, которая ответила первой. В панели это
   * читалось так: человек заявил об обмане, а под разбором стояло «текст не
   * направлен против какой-либо группы людей».
   */
  checks: Partial<Record<string, TypeCheck>>;
  claim: string | null;
  factVerdict: string | null;
  sources: string[];
  /**
   * Почему разбор не удался целиком или частично.
   *
   * Чаще всего это ссылка: площадка потребовала входа, запись закрыта,
   * ролик удалён. На тестировании проверяющие видели «не смог по ссылке
   * открыть» и шли спрашивать, сломался ли сервис, — причина всё это время
   * лежала в журнале и никому не показывалась.
   */
  aiError: string | null;

  attachments: {
    id: string;
    kind: string;
    name: string;
    mime: string;
    public: boolean;
    /** Что записано в QR-коде на снимке и куда ведёт. Пусто — кода нет. */
    qrSummary: string | null;
    /** Размытие личных данных, см. src/server/redact.ts. */
    redactBoxes: string | null;
    redactBy: string | null;
    redactedAt: Date | null;
  }[];
};

/** Статья закона в том виде, в каком её читает проверяющий. */
export type ReportLaw = {
  label: string;
  title: string;
  act: string;
  why: string;
  confidence: number;
  /** Состояние сверки статьи юристом. Пока черновик — наружу не отдаём. */
  checked: string;
};

/** Разбор сохранённой статьи. Кривую запись считаем отсутствующей. */
function parseLaw(raw: string | null): ReportLaw | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ReportLaw> | null;
    return parsed && typeof parsed.label === "string"
      ? {
          label: parsed.label,
          title: parsed.title ?? "",
          act: parsed.act ?? "",
          why: parsed.why ?? "",
          confidence: typeof parsed.confidence === "number" ? parsed.confidence : 0,
          checked: parsed.checked ?? "",
        }
      : null;
  } catch {
    return null;
  }
}

export type Filter = {
  status: ReportStatus | "ALL";
  query: string;
  page: number;
};

export type Page = {
  rows: ReportRow[];
  total: number;
  page: number;
  pages: number;
  counts: Record<string, number>;
};

export async function loadReports(filter: Filter): Promise<Page> {
  const where = buildWhere(filter);
  const page = Math.max(1, filter.page);

  const [rows, total, counts] = await Promise.all([
    db.report.findMany({
      where,
      orderBy: order(filter.status),
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: {
        violationType: { select: { slug: true } },
        reviewedBy: { select: { name: true, email: true } },
        attachments: {
          select: {
            id: true,
            kind: true,
            name: true,
            mime: true,
            public: true,
            qrSummary: true,
            redactBoxes: true,
            redactBy: true,
            redactedAt: true,
          },
          orderBy: { createdAt: "asc" },
        },
        aiChecks: {
          where: { ok: true },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { claim: true, factVerdict: true, sources: true, error: true },
        },
      },
    }),
    db.report.count({ where }),
    countByStatus(),
  ]);

  const ready = rows.map(toRow);
  await inRussian(ready);

  return {
    rows: ready,
    total,
    page,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    counts,
  };
}

/*
  Разбор ИИ в панели — по-русски.

  Модель пишет по-английски, а проверяющие читают по-русски. Переводы
  берём только готовые: двадцать пять карточек ждать модель не будут, а
  переводы готовятся сразу после разбора. Не успел — видно оригинал.
*/
/** Идёт ли уже фоновый перевод: модель одна, второй заход только мешает. */
let warming = false;

async function inRussian(rows: ReportRow[]): Promise<void> {
  const texts = rows.flatMap((row) => [
    row.headline,
    row.aiSource === "model" ? row.aiSummary : null,
    ...Object.values(row.checks).map((check) => check?.explanation),
  ]);
  const translated = await translateTexts(texts, "ru", { live: false });

  // Чего нет в готовых — переводим в фоне, к следующему открытию будет.
  // Старые сообщения прогревались только после решения, и в очереди
  // заголовки и разбор так и стояли по-английски.
  const missing = texts.filter((text, index) => text && translated[index] === text.trim());
  if (missing.length > 0 && !warming) {
    warming = true;
    after(async () => {
      try {
        await translateTexts(missing, "ru", { live: true, waitMs: 5 * 60_000 });
      } finally {
        warming = false;
      }
    });
  }

  let at = 0;
  for (const row of rows) {
    row.headline = translated[at++];
    if (row.aiSource === "model") row.aiSummary = translated[at];
    at++;
    for (const check of Object.values(row.checks)) {
      if (check) check.explanation = translated[at] ?? check.explanation;
      at++;
    }
  }
}

function buildWhere(filter: Filter) {
  const status = filter.status === "ALL" ? undefined : filter.status;
  const query = filter.query.trim();
  if (!query) return { status };

  // Ищем по номеру и по тексту — этого хватает, чтобы найти нужное дело.
  return {
    status,
    OR: [
      { publicId: { contains: query } },
      // Заголовок — то, чем проверяющий сам назвал дело, и по нему его и
      // вспоминают: «то, про пенсии». Раньше по нему не искалось.
      { headline: { contains: query } },
      { authorComment: { contains: query } },
      { publicComment: { contains: query } },
      { city: { contains: query } },
    ],
  };
}

/**
 * Непроверенное — по убыванию уверенности разбора: сверху самое похожее на
 * настоящее нарушение. Решённое — по дате решения, как в журнале: только что
 * подтверждённое или поправленное стоит первым, и искать его не надо. Раньше
 * здесь стояла дата подачи, и дело после правки терялось где-то в середине.
 */
function order(status: Filter["status"]) {
  if (status === REPORT_STATUS.PENDING) {
    return [{ aiConfidence: "desc" as const }, { createdAt: "asc" as const }];
  }
  if (status === REPORT_STATUS.APPROVED || status === REPORT_STATUS.REJECTED) {
    return [
      { reviewedAt: { sort: "desc" as const, nulls: "last" as const } },
      { createdAt: "desc" as const },
    ];
  }
  return [{ createdAt: "desc" as const }];
}

async function countByStatus(): Promise<Record<string, number>> {
  const grouped = await db.report.groupBy({ by: ["status"], _count: true });
  const counts: Record<string, number> = { ALL: 0 };

  for (const row of grouped) {
    counts[row.status] = row._count;
    counts.ALL += row._count;
  }
  return counts;
}

function toRow(row: {
  id: number;
  publicId: string;
  receiptToken: string | null;
  status: string;
  channel: string;
  headline: string | null;
  authorComment: string | null;
  publicComment: string | null;
  mediaLink: string | null;
  city: string | null;
  regionCode: string | null;
  createdAt: Date;
  happenedAt: Date | null;
  reviewedAt: Date | null;
  moderatorComment: string | null;
  aiVerdict: string | null;
  aiConfidence: number | null;
  aiSummary: string | null;
  aiSource: string | null;
  reviewVerdict: string | null;
  reviewConfidence: number | null;
  reviewSummary: string | null;
  aiExtractedText: string | null;
  aiTypeChecks: string | null;
  aiMarkers: string | null;
  aiLaw: string | null;
  aiTerminology: string | null;
  violationType: { slug: string };
  reviewedBy: { name: string | null; email: string } | null;
  attachments: {
    id: string;
    kind: string;
    name: string;
    mime: string;
    public: boolean;
    qrSummary: string | null;
    redactBoxes: string | null;
    redactBy: string | null;
    redactedAt: Date | null;
  }[];
  aiChecks: {
    claim: string | null;
    factVerdict: string | null;
    sources: string | null;
    error: string | null;
  }[];
}): ReportRow {
  const check = row.aiChecks[0];

  return {
    id: row.id,
    publicId: row.publicId,
    receiptToken: row.receiptToken,
    status: row.status as ReportStatus,
    channel: row.channel,
    headline: row.headline,
    typeSlug: row.violationType.slug,
    story: row.authorComment,
    publicStory: row.publicComment,
    link: row.mediaLink,
    source: hostFromUrl(row.mediaLink),
    city: row.city,
    regionCode: row.regionCode,
    createdAt: row.createdAt,
    happenedAt: row.happenedAt,
    reviewedAt: row.reviewedAt,
    reviewedBy: row.reviewedBy?.name ?? row.reviewedBy?.email ?? null,
    moderatorComment: row.moderatorComment,

    aiVerdict: row.aiVerdict,
    aiConfidence: row.aiConfidence,
    aiSummary: row.aiSummary,
    aiSource: row.aiSource,
    reviewVerdict: row.reviewVerdict,
    reviewConfidence: row.reviewConfidence,
    reviewSummary: row.reviewSummary,
    aiExtractedText: row.aiExtractedText,
    markers: markersOf(row.aiMarkers),
    law: parseLaw(row.aiLaw),
    terminology: row.aiTerminology,
    checks: parseChecks(row.aiTypeChecks),
    claim: check?.claim ?? null,
    factVerdict: check?.factVerdict ?? null,
    // В базе ссылки одной строкой через перенос — массивов в SQLite нет.
    sources: check?.sources ? check.sources.split("\n").filter(Boolean) : [],
    aiError: check?.error ?? null,

    attachments: row.attachments,
  };
}

/** Сколько сообщений ждёт проверки. Нужно для значка в меню. */
export const countPending = () =>
  db.report.count({ where: { status: REPORT_STATUS.PENDING } });
