import { db } from "@/lib/db";
import { REPORT_STATUS } from "@/lib/enums";
import {
  inDigest,
  isRussian,
  newsKey,
  samePublisher,
  splitPublisher,
} from "./news-data";
import { loadViolationTypes, type ViolationType } from "./violations";
import { decodeEntities, hostFromUrl } from "@/lib/format";

// Всё, что главная просит у базы. Одна функция — один вопрос,
// форматирование не здесь, а в компонентах.

const CONFIRMED = { status: REPORT_STATUS.APPROVED };

export type CaseRow = {
  id: number;
  publicId: string;
  /** Короткий заголовок случая. Пусто у старых записей — тогда показываем вид. */
  headline: string | null;
  typeSlug: string;
  source: string | null;
  city: string | null;
  checkedAt: Date;
};

export type NewsRow = {
  id: number;
  title: string;
  link: string;
  source: string;
  publishedAt: Date;
};

/** Сколько случаев подтверждено. */
const countCases = () => db.report.count({ where: CONFIRMED });

/** Сколько сообщений пришло всего — то же число, что в «Аналитике». */
const countReceived = () => db.report.count();

/** Сколько новостей собрано за всё время. */
const countNews = () => db.newsItem.count();

/** Сколько дней считаем «недавним». Месяц — привычная мерка. */
const RECENT_DAYS = 30;

/**
 * Подтверждено за последний месяц.
 *
 * Общий итог говорит «проект жил когда-то», месячный — «жив сейчас». Ради
 * этой разницы число и появилось: полоса из четырёх итогов за всё время не
 * менялась месяцами и потому ничего не сообщала.
 */
const countRecent = () =>
  db.report.count({
    where: {
      ...CONFIRMED,
      reviewedAt: { gte: new Date(Date.now() - RECENT_DAYS * 86_400_000) },
    },
  });

/**
 * Сколько дней идёт активная проверка.
 *
 * Это счётчик работы проекта, а не средний срок рассмотрения: число растёт
 * на единицу каждый день. Так решено проектом — показывать, что проверка
 * идёт непрерывно, а не сколько ждать ответа.
 *
 * Дата начала задана здесь и правится здесь же. Считаем по календарным
 * суткам, часовой пояс Бишкека: иначе счётчик прибавлялся бы ночью не
 * тогда, когда у читателя наступает новый день.
 */
const ACTIVE_SINCE = Date.UTC(2026, 8, 24); // 24 сентября 2026 года

const BISHKEK_OFFSET_MS = 6 * 60 * 60 * 1000;

function activeReviewDays(): number {
  const today = Date.now() + BISHKEK_OFFSET_MS;
  const days = Math.floor((today - ACTIVE_SINCE) / 86_400_000);
  return Math.max(1, days);
}

/** Последние подтверждённые случаи. */
async function loadCases(limit: number): Promise<CaseRow[]> {
  const rows = await db.report.findMany({
    where: CONFIRMED,
    // Сначала свежеопубликованные: случай, поданный в сентябре и
    // подтверждённый сегодня, иначе уезжал на третью страницу, и казалось,
    // что подтверждённое на сайт не вышло.
    orderBy: [{ reviewedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    take: limit,
    include: { violationType: true },
  });

  return rows.map((row) => ({
    id: row.id,
    publicId: row.publicId,
    headline: row.headline,
    typeSlug: row.violationType.slug,
    source: hostFromUrl(row.mediaLink),
    city: row.city,
    checkedAt: row.createdAt,
  }));
}

// Считаем по домену: три ссылки на facebook.com — одна площадка, не три.
async function countSources(): Promise<number> {
  const rows = await db.report.findMany({
    where: CONFIRMED,
    select: { mediaLink: true },
  });

  const hosts = new Set(
    rows.map((row) => hostFromUrl(row.mediaLink)).filter(Boolean),
  );
  return hosts.size;
}

// Англоязычные ленты обновляются чаще и по дате вылезали наверх — на
// русскоязычном сайте выходила стена нечитаемого. Сначала русские, потом
// добираем остальными: пустой раздел хуже чужого языка.
//
// Повторы ловим по заголовку: у перепечаток разные ссылки и guid.
async function loadNews(limit: number): Promise<NewsRow[]> {
  const pool = (
    await db.newsItem.findMany({
      orderBy: { publishedAt: "desc" },
      take: 200,
    })
  ).filter(inDigest);

  const seen = new Set<string>();
  return [
    ...pool.filter(isRussian),
    ...pool.filter((item) => !isRussian(item)),
  ]
    .filter((item) => {
      const key = newsKey(item.title);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit)
    .map((item) => {
      // Разбор заголовка общий с лентой новостей — см. splitPublisher.
      const parsed = splitPublisher(decodeEntities(item.title));

      return {
        id: item.id,
        title: parsed.title,
        link: item.link,
        source: parsed.publisher ?? samePublisher(item.source),
        publishedAt: item.publishedAt,
      };
    });
}

export type HomeData = {
  caseCount: number;
  /** Все сообщения, включая непроверенные и отклонённые. */
  receivedCount: number;
  /** Подтверждено за последний месяц. */
  recentCount: number;
  /** Средний срок проверки в днях. null — рассмотренных ещё слишком мало. */
  reviewDays: number | null;
  newsCount: number;
  sourceCount: number;
  types: ViolationType[];
  cases: CaseRow[];
  news: NewsRow[];
};

const CASES_ON_PAGE = 8;
const NEWS_ON_PAGE = 5;

export async function getHomeData(): Promise<HomeData> {
  const [caseCount, receivedCount, recentCount, reviewDays, newsCount, sourceCount, types, cases, news] =
    await Promise.all([
      countCases(),
      countReceived(),
      countRecent(),
      activeReviewDays(),
      countNews(),
      countSources(),
      loadViolationTypes(),
      loadCases(CASES_ON_PAGE),
      loadNews(NEWS_ON_PAGE),
    ]);

  return {
    caseCount,
    receivedCount,
    recentCount,
    reviewDays,
    newsCount,
    sourceCount,
    types,
    cases,
    news,
  };
}
