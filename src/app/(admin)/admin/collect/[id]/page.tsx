import Link from "next/link";
import { notFound } from "next/navigation";

import { db } from "@/lib/db";
import { requireStaff } from "@/lib/guard";
import { PLATFORMS } from "@/server/collect/sources";
import {
  addQuery,
  addSource,
  deleteProject,
  removeQuery,
  removeSource,
  startRun,
  toggleQuery,
  toggleSource,
  updateProject,
} from "@/server/collect-actions";

export const metadata = { title: "Проект сбора" };
export const dynamic = "force-dynamic";

const when = new Intl.DateTimeFormat("ru", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Bishkek" });
const dayValue = (date: Date | null) =>
  date ? new Intl.DateTimeFormat("sv", { timeZone: "Asia/Bishkek" }).format(date) : "";

type Params = { params: Promise<{ id: string }>; searchParams: Promise<{ err?: string; started?: string }> };

const HANDLE_HINT: Record<string, string> = {
  rss: "адрес ленты, https://…",
  telegram: "@канал или t.me/канал — только публичные",
  youtube_channel: "id канала, начинается с UC",
  youtube_search: "не нужно — слова берутся из запросов",
};

export default async function ProjectPage({ params, searchParams }: Params) {
  await requireStaff();
  const { id } = await params;
  const { err, started } = await searchParams;

  const project = await db.collectProject.findUnique({
    where: { id: Number(id) || 0 },
    include: {
      sources: { orderBy: { id: "asc" }, include: { _count: { select: { records: true } } } },
      queries: { orderBy: { id: "asc" } },
      runs: { orderBy: { id: "desc" }, take: 10 },
      _count: { select: { records: true } },
    },
  });
  if (!project) notFound();

  const youtubeKey = Boolean(process.env.YOUTUBE_API_KEY);
  const running = project.runs.some((run) => run.status === "running");

  return (
    <main className="panel">
      <p>
        <Link href="/admin/collect">← Все проекты</Link>
      </p>
      <h1>{project.name}</h1>
      {project.description ? <p className="lead">{project.description}</p> : null}

      {err ? <p className="error">{err}</p> : null}
      {started ? (
        <p className="note">Сбор запущен. Он идёт в фоне — обновите страницу через минуту-другую.</p>
      ) : null}

      <p>
        <Link href={`/admin/collect/${project.id}/records`}>
          <b>Собранные записи: {project._count.records} →</b>
        </Link>
      </p>

      <form action={startRun}>
        <input type="hidden" name="id" value={project.id} />
        <button type="submit" disabled={running}>
          {running ? "Сбор идёт…" : "Запустить сбор"}
        </button>{" "}
        <span className="note">Повторный запуск дособирает новое и обновит цифры у старого.</span>
      </form>

      <h2>Настройки</h2>
      <form action={updateProject}>
        <input type="hidden" name="id" value={project.id} />
        <label>
          <input type="checkbox" name="autoRun" defaultChecked={project.autoRun} /> Собирать по
          расписанию, раз в час
        </label>
        <label>
          Не брать публикации раньше
          <br />
          <input type="date" name="since" defaultValue={dayValue(project.since)} />
        </label>
        <button type="submit">Сохранить</button>
      </form>

      <h2>Источники</h2>
      {project.sources.length ? (
        <table>
          <thead>
            <tr>
              <th>Источник</th>
              <th>Площадка</th>
              <th>Записей</th>
              <th>Последний обход</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {project.sources.map((source) => (
              <tr key={source.id}>
                <td>
                  {source.enabled ? source.name : <s>{source.name}</s>}
                  {source.handle ? <div className="id">{source.handle}</div> : null}
                </td>
                <td>{PLATFORMS[source.platform as keyof typeof PLATFORMS] ?? source.platform}</td>
                <td>{source._count.records}</td>
                <td>
                  {source.lastRunAt ? when.format(source.lastRunAt) : "—"}
                  {source.lastError ? <div className="error">{source.lastError}</div> : null}
                </td>
                <td>
                  <form action={toggleSource} style={{ display: "inline" }}>
                    <input type="hidden" name="id" value={source.id} />
                    <button type="submit">{source.enabled ? "Выключить" : "Включить"}</button>
                  </form>{" "}
                  <form action={removeSource} style={{ display: "inline" }}>
                    <input type="hidden" name="id" value={source.id} />
                    <button type="submit" className="danger">
                      Удалить
                    </button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="note">Источников пока нет.</p>
      )}

      <form action={addSource}>
        <input type="hidden" name="projectId" value={project.id} />
        <label>
          Площадка
          <br />
          <select name="platform" defaultValue="telegram">
            {Object.entries(PLATFORMS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Адрес или имя
          <br />
          <input name="handle" size={50} placeholder="@kaktus_media, https://24.kg/rss/, UC…" />
        </label>
        <label>
          Как подписывать, необязательно
          <br />
          <input name="name" size={40} />
        </label>
        <button type="submit">Добавить источник</button>
        <p className="note">
          {Object.entries(HANDLE_HINT).map(([key, hint]) => (
            <span key={key}>
              <b>{PLATFORMS[key as keyof typeof PLATFORMS]}:</b> {hint}.{" "}
            </span>
          ))}
        </p>
        {youtubeKey ? null : (
          <p className="warn">
            Для YouTube нужен ключ YouTube Data API в настройках сайта (YOUTUBE_API_KEY). Пока
            его нет, источники YouTube будут завершаться ошибкой.
          </p>
        )}
        <p className="note">
          Telegram собирается из открытой веб-версии канала: последние ~100 постов за обход,
          без комментариев. Комментарии появятся с учётной записью проекта и API.
        </p>
      </form>

      <h2>Поисковые запросы</h2>
      <p className="note">
        Без запросов источник берётся целиком. С запросами сохраняется только то, что
        подходит хотя бы под один.
      </p>
      {project.queries.length ? (
        <table>
          <thead>
            <tr>
              <th>Запрос</th>
              <th>Словоформы</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {project.queries.map((query) => (
              <tr key={query.id}>
                <td>
                  {query.enabled ? query.name : <s>{query.name}</s>}
                  {query.name !== query.expression ? <div className="id">{query.expression}</div> : null}
                </td>
                <td>{query.wordForms ? "да" : "нет"}</td>
                <td>
                  <form action={toggleQuery} style={{ display: "inline" }}>
                    <input type="hidden" name="id" value={query.id} />
                    <button type="submit">{query.enabled ? "Выключить" : "Включить"}</button>
                  </form>{" "}
                  <form action={removeQuery} style={{ display: "inline" }}>
                    <input type="hidden" name="id" value={query.id} />
                    <button type="submit" className="danger">
                      Удалить
                    </button>
                  </form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      <form action={addQuery}>
        <input type="hidden" name="projectId" value={project.id} />
        <label>
          Запрос
          <br />
          <input name="expression" size={70} required placeholder='(мошенни* ИЛИ "код из смс") -реклама' />
        </label>
        <label>
          Название, необязательно
          <br />
          <input name="name" size={40} />
        </label>
        <label>
          <input type="checkbox" name="wordForms" defaultChecked /> С учётом словоформ (для
          кыргызского почти обязательно)
        </label>
        <button type="submit">Добавить запрос</button>
      </form>

      <details>
        <summary>Как писать запросы</summary>
        <table>
          <tbody>
            <tr><td><code>слово</code></td><td>слово целиком</td></tr>
            <tr><td><code>слово*</code></td><td>слово с любым окончанием</td></tr>
            <tr><td><code>&quot;точная фраза&quot;</code></td><td>фраза подряд</td></tr>
            <tr><td><code>#хештег</code></td><td>хештег</td></tr>
            <tr><td><code>банк код</code> или <code>банк И код</code></td><td>оба слова</td></tr>
            <tr><td><code>банк ИЛИ карта</code></td><td>любое из слов</td></tr>
            <tr><td><code>-реклама</code> или <code>НЕ реклама</code></td><td>исключить</td></tr>
            <tr><td><code>( … )</code></td><td>группировка</td></tr>
            <tr><td><code>/\d{4} \d{2}\*\*/</code></td><td>регулярное выражение, по исходному тексту</td></tr>
          </tbody>
        </table>
        <p className="note">
          Регистр, латиница вместо кириллицы («СP0ЧН0») и написание ң/н, ө/о, ү/у значения не
          имеют. YouTube получает только положительные слова, точный отбор — у нас.
        </p>
      </details>

      <h2>Последние запуски</h2>
      {project.runs.length ? (
        <table>
          <thead>
            <tr>
              <th>Начало</th>
              <th>Кто</th>
              <th>Статус</th>
              <th>Найдено</th>
              <th>Сохранено</th>
              <th>Повторов</th>
              <th>Подробно</th>
            </tr>
          </thead>
          <tbody>
            {project.runs.map((run) => (
              <tr key={run.id}>
                <td>{when.format(run.startedAt)}</td>
                <td>{run.startedBy ?? "—"}</td>
                <td>{run.status}</td>
                <td>{run.found}</td>
                <td>{run.kept}</td>
                <td>{run.duplicates}</td>
                <td>
                  {run.log ? (
                    <details>
                      <summary>журнал</summary>
                      <pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(JSON.parse(run.log), null, 1)}</pre>
                    </details>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="note">Сбор ещё не запускали.</p>
      )}

      <h2>Удаление проекта</h2>
      <form action={deleteProject}>
        <input type="hidden" name="id" value={project.id} />
        <label>
          Удалятся все записи и разметка проекта. Впишите «удалить»:
          <br />
          <input name="confirm" size={12} />
        </label>
        <button type="submit" className="danger">
          Удалить проект
        </button>
      </form>
    </main>
  );
}
