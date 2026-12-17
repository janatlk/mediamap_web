import { db } from "@/lib/db";
import { matches, parseQuery, QueryError } from "@/lib/collect/query";

/*
  Выборка собранных записей для таблицы и выгрузки.

  Поиск идёт тем же языком запросов, что и сбор (src/lib/collect/query.ts),
  поэтому проверяется в коде, а не в базе: SQLite не знает ни словоформ, ни
  наших связок. База отдаёт строки по простым фильтрам, а слова проверяются
  поверх. На десятках тысяч записей этого хватает с запасом; для сотен
  тысяч поиск переедет в полнотекстовый индекс — см. план парсинга.
*/

export type Filters = {
  q?: string;
  wordForms?: boolean;
  sourceId?: number;
  language?: string;
  contentType?: string;
  status?: string;
  categoryId?: number;
  from?: string;
  to?: string;
  /** Показывать и повторы. По умолчанию только основные записи. */
  duplicates?: boolean;
};

export const PAGE_SIZE = 50;

/** Потолок строк, которые база отдаёт на проверку словами. */
const SCAN_LIMIT = 20_000;

export function filtersFrom(params: Record<string, string | undefined>): Filters {
  const int = (value?: string) => (value && /^\d+$/.test(value) ? Number(value) : undefined);
  return {
    q: params.q?.trim() || undefined,
    wordForms: params.wf !== "0",
    sourceId: int(params.source),
    language: params.lang || undefined,
    contentType: params.type || undefined,
    status: params.status || undefined,
    categoryId: int(params.cat),
    from: params.from || undefined,
    to: params.to || undefined,
    duplicates: params.dup === "1",
  };
}

const day = (value: string, end = false) => {
  const date = new Date(`${value}T${end ? "23:59:59" : "00:00:00"}+06:00`);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

/** Последняя оценка записи — по ней и фильтр по категории, и статус в таблице. */
export function latestCategories(annotations: { categories: string; origin: string }[]): number[] {
  const human = annotations.filter((item) => item.origin === "human");
  const last = (human.length ? human : annotations).at(-1);
  if (!last) return [];
  try {
    const parsed = JSON.parse(last.categories) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is number => typeof item === "number") : [];
  } catch {
    return [];
  }
}

export type Selection = {
  ids: number[];
  total: number;
  error: string | null;
};

/** Номера подходящих записей по порядку — новые сверху. */
export async function selectIds(projectId: number, filters: Filters): Promise<Selection> {
  let tree = null;
  if (filters.q) {
    try {
      tree = parseQuery(filters.q);
    } catch (error) {
      if (error instanceof QueryError) return { ids: [], total: 0, error: error.message };
      throw error;
    }
  }

  const from = filters.from ? day(filters.from) : undefined;
  const to = filters.to ? day(filters.to, true) : undefined;

  const rows = await db.collectRecord.findMany({
    where: {
      projectId,
      ...(filters.duplicates ? {} : { duplicateOfId: null }),
      ...(filters.sourceId ? { sourceId: filters.sourceId } : {}),
      ...(filters.language ? { language: filters.language } : {}),
      ...(filters.contentType ? { contentType: filters.contentType } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(from || to ? { publishedAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
    },
    orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
    take: SCAN_LIMIT,
    select: {
      id: true,
      textOriginal: true,
      textNormalized: true,
      annotations: filters.categoryId
        ? { select: { categories: true, origin: true }, orderBy: { id: "asc" } }
        : false,
    },
  });

  const ids = rows
    .filter((row) =>
      tree
        ? matches(tree, row.textOriginal, { wordForms: filters.wordForms, normalized: row.textNormalized })
        : true,
    )
    .filter((row) =>
      filters.categoryId
        ? latestCategories((row as { annotations?: { categories: string; origin: string }[] }).annotations ?? [])
            .includes(filters.categoryId)
        : true,
    )
    .map((row) => row.id);

  return { ids, total: ids.length, error: null };
}

/** Записи целиком — для страницы таблицы и для выгрузки. */
export function loadRecords(ids: number[]) {
  return db.collectRecord.findMany({
    where: { id: { in: ids } },
    include: {
      source: { select: { name: true, platform: true } },
      annotations: { orderBy: { id: "asc" } },
      parent: { select: { id: true, textOriginal: true, url: true } },
      _count: { select: { duplicates: true, children: true } },
    },
  });
}

export type LoadedRecord = Awaited<ReturnType<typeof loadRecords>>[number];

/** Записи в том же порядке, что номера. */
export async function loadOrdered(ids: number[]): Promise<LoadedRecord[]> {
  const rows = await loadRecords(ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.map((id) => byId.get(id)).filter((row): row is LoadedRecord => Boolean(row));
}
