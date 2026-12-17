import { db } from "@/lib/db";
import { fingerprint, nearDuplicate, simhash } from "@/lib/collect/dedupe";
import { detectLanguage } from "@/lib/collect/language";
import { normalize, tidy } from "@/lib/collect/normalize";
import { matches, parseQuery, positiveTerms, type Node } from "@/lib/collect/query";
import { fetchSource, type Fetched } from "./sources";

/*
  Один обход проекта: все включённые источники, отбор по запросам, повторы.

  Порядок для каждой записи:
    1. чистим текст и определяем язык;
    2. проверяем по запросам проекта; нет запросов — берём всё;
    3. сохраняем или обновляем (по источнику и номеру в нём): повторный
       запуск не плодит копий, а у старой записи обновляются цифры;
    4. ищем повтор: сначала точный по отпечатку, потом почти одинаковый.

  Комментарий идёт вслед за публикацией: подошла публикация — берём и её
  комментарии. Подошёл только комментарий — берём его и публикацию над ним,
  чтобы было видно, на что он отвечает.

  Ошибка одного источника не роняет обход: она пишется в его строку и в
  журнал запуска, остальные источники собираются дальше.
*/

/** Сколько последних записей проекта держим для поиска почти-повторов. */
const NEAR_WINDOW = 3000;

/** Запуск, повисший дольше этого, считается брошенным. */
const STALE_RUN_MS = 30 * 60 * 1000;

type Compiled = { id: number; tree: Node; wordForms: boolean };

type Near = { id: number; text: string; simhash: string };

export type RunSummary = { runId: number; status: string; found: number; kept: number; duplicates: number };

export class RunBusy extends Error {}

export async function runProject(projectId: number, startedBy: string): Promise<RunSummary> {
  const busy = await db.collectRun.findFirst({
    where: { projectId, status: "running", startedAt: { gt: new Date(Date.now() - STALE_RUN_MS) } },
  });
  if (busy) throw new RunBusy("Сбор по этому проекту уже идёт");

  const project = await db.collectProject.findUniqueOrThrow({
    where: { id: projectId },
    include: {
      sources: { where: { enabled: true } },
      queries: { where: { enabled: true } },
    },
  });

  const run = await db.collectRun.create({ data: { projectId, startedBy } });
  const log: Record<string, unknown>[] = [];

  const compiled: Compiled[] = [];
  for (const query of project.queries) {
    try {
      compiled.push({ id: query.id, tree: parseQuery(query.expression), wordForms: query.wordForms });
    } catch (error) {
      log.push({ query: query.name, error: (error as Error).message });
    }
  }
  const terms = [...new Set(compiled.flatMap((query) => positiveTerms(query.tree)))];

  const recent: Near[] = (
    await db.collectRecord.findMany({
      where: { projectId, duplicateOfId: null },
      orderBy: { id: "desc" },
      take: NEAR_WINDOW,
      select: { id: true, textNormalized: true, simhash: true },
    })
  ).map((row) => ({ id: row.id, text: row.textNormalized, simhash: row.simhash }));

  let found = 0;
  let kept = 0;
  let duplicates = 0;
  let failed = 0;

  /** Какой запрос подходит. undefined — не подходит ни один. */
  const pick = (text: string, normalized: string): number | null | undefined => {
    if (compiled.length === 0) return null;
    const hit = compiled.find((query) => matches(query.tree, text, { wordForms: query.wordForms, normalized }));
    return hit ? hit.id : undefined;
  };

  async function save(
    item: Fetched,
    sourceId: number,
    queryId: number | null,
    parentId: number | null,
  ): Promise<number | null> {
    const text = tidy(item.text);
    if (!text) return null;
    const normalized = normalize(text);
    const language = detectLanguage(text);
    const print = fingerprint(text);
    const slip = simhash(text);

    const fields = {
      contentType: item.contentType,
      url: item.url,
      publishedAt: item.publishedAt,
      textOriginal: text,
      textNormalized: normalized,
      authorLabel: item.authorLabel,
      metrics: item.metrics ? JSON.stringify(item.metrics) : null,
      media: item.media,
      fingerprint: print,
      simhash: slip,
    };

    const existing = await db.collectRecord.findUnique({
      where: { sourceId_externalId: { sourceId, externalId: item.externalId } },
      select: { id: true, languageManual: true },
    });

    if (existing) {
      // Повторный сбор: обновляем текст и цифры, разметку и ручной язык не трогаем.
      await db.collectRecord.update({
        where: { id: existing.id },
        data: {
          ...fields,
          ...(existing.languageManual
            ? {}
            : { language: language.language, languageConfidence: language.confidence }),
        },
      });
      return existing.id;
    }

    let duplicateOfId: number | null = null;
    if (print) {
      const same = await db.collectRecord.findFirst({
        where: { projectId, fingerprint: print, duplicateOfId: null },
        select: { id: true },
      });
      duplicateOfId = same?.id ?? null;
    }
    if (!duplicateOfId) {
      duplicateOfId = recent.find((row) => nearDuplicate(row, { text: normalized, simhash: slip }))?.id ?? null;
    }

    const created = await db.collectRecord.create({
      data: {
        ...fields,
        projectId,
        sourceId,
        externalId: item.externalId,
        language: language.language,
        languageConfidence: language.confidence,
        parentId,
        queryId,
        duplicateOfId,
      },
      select: { id: true },
    });

    kept += 1;
    if (duplicateOfId) duplicates += 1;
    else recent.unshift({ id: created.id, text: normalized, simhash: slip });
    return created.id;
  }

  for (const source of project.sources) {
    const report: Record<string, unknown> = { source: source.name, platform: source.platform };
    let sourceKept = 0;

    try {
      const result = await fetchSource(
        { platform: source.platform, name: source.name, handle: source.handle, cursor: source.cursor },
        { terms, since: project.since },
      );

      for (const item of result.items) {
        found += 1 + item.children.length;
        if (project.since && item.publishedAt && item.publishedAt < project.since) continue;

        const postText = tidy(item.text);
        const postQuery = pick(postText, normalize(postText));
        const matchingChildren = item.children
          .map((child) => ({ child, query: pick(child.text, normalize(child.text)) }))
          .filter((entry) => postQuery !== undefined || entry.query !== undefined);

        if (postQuery === undefined && matchingChildren.length === 0) continue;

        const before = kept;
        const parentId = await save(item, source.id, postQuery ?? null, null);
        for (const { child, query } of matchingChildren) {
          await save(child, source.id, query ?? postQuery ?? null, parentId);
        }
        sourceKept += kept - before;
      }

      report.found = result.items.length;
      report.kept = sourceKept;
      if (result.note) report.note = result.note;

      await db.collectSource.update({
        where: { id: source.id },
        data: { lastRunAt: new Date(), lastStatus: "ok", lastError: null, cursor: result.cursor },
      });
    } catch (error) {
      failed += 1;
      report.error = (error as Error).message;
      await db.collectSource.update({
        where: { id: source.id },
        data: { lastRunAt: new Date(), lastStatus: "error", lastError: (error as Error).message },
      });
    }

    log.push(report);
  }

  const status =
    failed === 0 ? "ok" : failed === project.sources.length ? "error" : "partial";

  await db.collectRun.update({
    where: { id: run.id },
    data: { finishedAt: new Date(), status, found, kept, duplicates, log: JSON.stringify(log) },
  });

  return { runId: run.id, status, found, kept, duplicates };
}

/** Все проекты со сбором по расписанию — для таймера. */
export async function runScheduled(): Promise<RunSummary[]> {
  const projects = await db.collectProject.findMany({ where: { autoRun: true }, select: { id: true } });
  const out: RunSummary[] = [];
  for (const project of projects) {
    try {
      out.push(await runProject(project.id, "расписание"));
    } catch (error) {
      if (!(error instanceof RunBusy)) throw error;
    }
  }
  return out;
}
