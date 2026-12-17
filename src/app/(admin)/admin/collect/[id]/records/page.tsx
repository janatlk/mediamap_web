import Link from "next/link";
import { notFound } from "next/navigation";

import { db } from "@/lib/db";
import { requireStaff } from "@/lib/guard";
import { LANGUAGE_NAME, type Language } from "@/lib/collect/language";
import { pieces } from "@/lib/highlight";
import { annotate, suggestAi } from "@/server/collect-actions";
import { PLATFORMS } from "@/server/collect/sources";
import { filtersFrom, latestCategories, loadOrdered, PAGE_SIZE, selectIds } from "@/server/collect/records";

export const metadata = { title: "Собранные записи" };
export const dynamic = "force-dynamic";

/*
  Собранные записи: поиск, фильтры, разметка, выгрузка.

  Все фильтры — в адресе (обычная форма GET): выборку можно сохранить в
  закладке или переслать коллеге, и ровно её же выгружает кнопка экспорта.

  Разметка — прямо в строке, под текстом. Каждое сохранение — новая
  оценка, а не правка старой: ТЗ требует хранить все версии разметки с
  автором, временем и версией инструкции.
*/

const when = new Intl.DateTimeFormat("ru", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Bishkek" });

const STATUS: Record<string, string> = { new: "не размечена", annotated: "размечена", excluded: "исключена" };
const TYPES: Record<string, string> = {
  post: "пост", comment: "комментарий", article: "статья", video: "видео", repost: "репост",
};

type Params = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
};

export default async function RecordsPage({ params, searchParams }: Params) {
  await requireStaff();
  const { id } = await params;
  const query = await searchParams;

  const project = await db.collectProject.findUnique({
    where: { id: Number(id) || 0 },
    include: { sources: { orderBy: { id: "asc" } } },
  });
  if (!project) notFound();

  const filters = filtersFrom(query);
  const selection = await selectIds(project.id, filters);
  const pages = Math.max(1, Math.ceil(selection.total / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(query.page) || 1), pages);
  const records = await loadOrdered(selection.ids.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE));

  const categories = await db.collectCategory.findMany({ orderBy: [{ position: "asc" }, { id: "asc" }] });
  const categoryName = new Map(categories.map((category) => [category.id, category.name]));
  const roots = categories.filter((category) => !category.parentId);
  const childrenOf = (parentId: number) => categories.filter((category) => category.parentId === parentId);

  // Адрес той же выборки — для страниц, выгрузки и возврата после разметки.
  const keep = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value && !["page", "err"].includes(key)) keep.set(key, value);
  }
  const base = `/admin/collect/${project.id}/records`;
  const pageHref = (target: number) => {
    const next = new URLSearchParams(keep);
    next.set("page", String(target));
    return `${base}?${next}`;
  };
  const returnTo = `${base}?${new URLSearchParams({ ...Object.fromEntries(keep), page: String(page) })}`;
  const exportHref = (format: string) => `/admin/collect/${project.id}/export?${new URLSearchParams({ ...Object.fromEntries(keep), format })}`;

  // Подсветка по словам из поиска: видно, за что запись попала в выборку.
  const highlight = filters.q ? filters.q.replace(/[()"«»]/g, " ").split(/\s+/).filter((word) => word.length > 2 && !word.startsWith("-") && !/^(и|или|не|and|or|not)$/i.test(word)) : [];

  return (
    <main className="panel">
      <p>
        <Link href={`/admin/collect/${project.id}`}>← {project.name}</Link>
      </p>
      <h1>Собранные записи</h1>
      {query.err ? <p className="error">{query.err}</p> : null}

      <form method="get" className="search">
        <label>
          Поиск (тот же язык запросов, что при сборе)
          <br />
          <input name="q" size={60} defaultValue={filters.q ?? ""} placeholder='мошенни* -реклама' />
        </label>
        <label>
          <input type="checkbox" name="wf" value="0" defaultChecked={filters.wordForms === false} /> без словоформ
        </label>
        <p>
          <select name="source" defaultValue={filters.sourceId ?? ""}>
            <option value="">все источники</option>
            {project.sources.map((source) => (
              <option key={source.id} value={source.id}>
                {source.name}
              </option>
            ))}
          </select>{" "}
          <select name="lang" defaultValue={filters.language ?? ""}>
            <option value="">любой язык</option>
            {Object.entries(LANGUAGE_NAME).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>{" "}
          <select name="type" defaultValue={filters.contentType ?? ""}>
            <option value="">любой вид</option>
            {Object.entries(TYPES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>{" "}
          <select name="status" defaultValue={filters.status ?? ""}>
            <option value="">любой статус</option>
            {Object.entries(STATUS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>{" "}
          <select name="cat" defaultValue={filters.categoryId ?? ""}>
            <option value="">любая категория</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.parentId ? `— ${category.name}` : category.name}
              </option>
            ))}
          </select>
        </p>
        <p>
          с <input type="date" name="from" defaultValue={filters.from ?? ""} /> по{" "}
          <input type="date" name="to" defaultValue={filters.to ?? ""} />{" "}
          <label style={{ display: "inline" }}>
            <input type="checkbox" name="dup" value="1" defaultChecked={filters.duplicates} /> показать
            повторы
          </label>
        </p>
        <button type="submit">Найти</button> <Link href={base}>сбросить</Link>
      </form>

      {selection.error ? <p className="error">Поиск не разобран: {selection.error}</p> : null}

      <p>
        Найдено: <b>{selection.total}</b>
        {selection.total ? (
          <>
            {" · "}выгрузить всё найденное: <a href={exportHref("xlsx")}>Excel</a> ·{" "}
            <a href={exportHref("csv")}>CSV</a>
          </>
        ) : null}
      </p>

      {records.length ? (
        <form method="get" action={`/admin/collect/${project.id}/export`} id="pick">
          <input type="hidden" name="format" value="xlsx" />
          <p className="note">
            Отметьте записи галочками, чтобы выгрузить только их:{" "}
            <button type="submit" name="format" value="xlsx">
              Выбранное в Excel
            </button>{" "}
            <button type="submit" name="format" value="csv">
              Выбранное в CSV
            </button>
          </p>
        </form>
      ) : null}

      {records.map((record) => {
        const cats = latestCategories(record.annotations);
        const lastHuman = record.annotations.filter((item) => item.origin === "human").at(-1);
        const ai = record.annotations.filter((item) => item.origin === "ai").at(-1);

        return (
          <article key={record.id} id={`r${record.id}`} className="card">
            <header>
              <input type="checkbox" name="ids" value={record.id} form="pick" />{" "}
              <b>#{record.id}</b> · {record.source.name} ·{" "}
              {PLATFORMS[record.source.platform as keyof typeof PLATFORMS] ?? record.source.platform} ·{" "}
              {TYPES[record.contentType] ?? record.contentType} ·{" "}
              {record.publishedAt ? when.format(record.publishedAt) : "без даты"} ·{" "}
              {LANGUAGE_NAME[record.language as Language] ?? record.language}
              {record.languageManual ? " (вручную)" : ` (${Math.round(record.languageConfidence * 100)}%)`} ·{" "}
              <span className={`badge ${record.status === "annotated" ? "approved" : record.status === "excluded" ? "rejected" : ""}`}>
                {STATUS[record.status] ?? record.status}
              </span>
              {record.duplicateOfId ? <> · повтор записи <a href={`#r${record.duplicateOfId}`}>#{record.duplicateOfId}</a></> : null}
              {record._count.duplicates ? ` · повторов: ${record._count.duplicates}` : null}
              {" · "}
              <a href={record.url} target="_blank" rel="noopener noreferrer nofollow">
                оригинал
              </a>
            </header>

            {record.parent ? (
              <p className="note">
                Ответ на: «{record.parent.textOriginal.slice(0, 160)}
                {record.parent.textOriginal.length > 160 ? "…" : ""}»
              </p>
            ) : null}

            <p style={{ whiteSpace: "pre-wrap" }}>
              {pieces(record.textOriginal, highlight).map((part, index) =>
                part.marked ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>,
              )}
            </p>

            <p className="note">
              {record.authorLabel ? `Автор: ${record.authorLabel} · ` : ""}
              {record.media ? `медиа: ${record.media} · ` : ""}
              {record.metrics ? `${record.metrics} · ` : ""}
              {record._count.children ? `комментариев собрано: ${record._count.children}` : ""}
            </p>

            {ai ? (
              <p className="note">
                <b>Предложение модели:</b> {ai.note}
              </p>
            ) : null}

            {record.annotations.filter((item) => item.origin === "human").length ? (
              <details>
                <summary>
                  Оценки экспертов ({record.annotations.filter((item) => item.origin === "human").length}); последняя:{" "}
                  {cats.map((cat) => categoryName.get(cat) ?? `#${cat}`).join(", ") || "без категорий"}
                </summary>
                <ul>
                  {record.annotations
                    .filter((item) => item.origin === "human")
                    .map((item) => (
                      <li key={item.id}>
                        {when.format(item.createdAt)} · {item.userEmail}
                        {item.guideline ? ` · инструкция ${item.guideline}` : ""} ·{" "}
                        {latestCategories([item]).map((cat) => categoryName.get(cat) ?? `#${cat}`).join(", ") || "без категорий"}
                        {item.note ? ` — ${item.note}` : ""}
                      </li>
                    ))}
                </ul>
              </details>
            ) : null}

            <details>
              <summary>Разметить</summary>
              {categories.length === 0 ? (
                <p className="note">
                  Категорий ещё нет — <Link href="/admin/collect/categories">заведите их</Link>.
                </p>
              ) : (
                <form action={annotate}>
                  <input type="hidden" name="recordId" value={record.id} />
                  <input type="hidden" name="returnTo" value={returnTo} />
                  {roots.map((root) => (
                    <div key={root.id}>
                      <label style={{ display: "inline" }}>
                        <input
                          type="checkbox"
                          name="category"
                          value={root.id}
                          defaultChecked={lastHuman ? cats.includes(root.id) : false}
                        />{" "}
                        <b>{root.name}</b>
                      </label>
                      {childrenOf(root.id).map((child) => (
                        <label key={child.id} style={{ display: "inline", marginLeft: "1.2em" }}>
                          <input
                            type="checkbox"
                            name="category"
                            value={child.id}
                            defaultChecked={lastHuman ? cats.includes(child.id) : false}
                          />{" "}
                          {child.name}
                        </label>
                      ))}
                    </div>
                  ))}
                  <p>
                    Язык:{" "}
                    <select name="language" defaultValue="">
                      <option value="">не менять</option>
                      {Object.entries(LANGUAGE_NAME).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>{" "}
                    <label style={{ display: "inline" }}>
                      <input type="checkbox" name="exclude" /> исключить из датасета
                    </label>
                  </p>
                  <input name="note" size={60} placeholder="Комментарий, если случай спорный" />{" "}
                  <button type="submit">Сохранить оценку</button>
                </form>
              )}
              <form action={suggestAi}>
                <input type="hidden" name="recordId" value={record.id} />
                <input type="hidden" name="returnTo" value={returnTo} />
                <button type="submit">Спросить модель</button>{" "}
                <span className="note">Предложение ляжет рядом, оценку ставите вы.</span>
              </form>
            </details>
          </article>
        );
      })}

      {pages > 1 ? (
        <p>
          {page > 1 ? <Link href={pageHref(page - 1)}>← раньше</Link> : null} страница {page} из {pages}{" "}
          {page < pages ? <Link href={pageHref(page + 1)}>дальше →</Link> : null}
        </p>
      ) : null}
    </main>
  );
}
