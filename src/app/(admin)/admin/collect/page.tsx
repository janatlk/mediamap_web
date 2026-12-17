import Link from "next/link";

import { db } from "@/lib/db";
import { requireStaff } from "@/lib/guard";
import { createProject } from "@/server/collect-actions";

export const metadata = { title: "Сбор данных" };
export const dynamic = "force-dynamic";

/*
  Сбор данных для датасета — отдельный раздел панели.

  Изолирован от остального сайта: свои таблицы, свои страницы, ни одной
  связи с заявками и дайджестом. Здесь собирают публикации из открытых
  источников, ищут по ним, размечают и выгружают.
*/

const when = new Intl.DateTimeFormat("ru", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Bishkek" });

export default async function CollectPage({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  await requireStaff();
  const { err } = await searchParams;

  const projects = await db.collectProject.findMany({
    orderBy: { id: "desc" },
    include: {
      _count: { select: { sources: true, queries: true, records: true } },
      runs: { orderBy: { id: "desc" }, take: 1 },
    },
  });

  return (
    <main className="panel">
      <h1>Сбор данных</h1>
      <p className="lead">
        Публикации из открытых источников для датасета: сбор по спискам каналов и
        поисковым запросам, отсев повторов, разметка, выгрузка в Excel и CSV.
      </p>
      <p className="note">
        Сейчас подключены ленты сайтов, публичные каналы Telegram и YouTube. Instagram,
        Facebook и Threads появятся после одобрения доступа Meta. Сами фото и видео не
        храним — только текст, отметку о медиа и ссылку на оригинал.
      </p>

      {err ? <p className="error">{err}</p> : null}

      <p>
        <Link href="/admin/collect/categories">Категории и инструкции разметки →</Link>
      </p>

      <h2>Проекты</h2>
      {projects.length === 0 ? (
        <p className="note">Проектов ещё нет. Заведите первый ниже.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Проект</th>
              <th>Источники</th>
              <th>Запросы</th>
              <th>Записей</th>
              <th>Последний сбор</th>
            </tr>
          </thead>
          <tbody>
            {projects.map((project) => (
              <tr key={project.id}>
                <td>
                  <Link href={`/admin/collect/${project.id}`}>{project.name}</Link>
                  {project.autoRun ? <span className="note"> · по расписанию</span> : null}
                </td>
                <td>{project._count.sources}</td>
                <td>{project._count.queries}</td>
                <td>
                  <Link href={`/admin/collect/${project.id}/records`}>{project._count.records}</Link>
                </td>
                <td>
                  {project.runs[0]
                    ? `${when.format(project.runs[0].startedAt)} · ${project.runs[0].status}`
                    : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2>Новый проект</h2>
      <form action={createProject}>
        <label>
          Название
          <br />
          <input name="name" size={50} required placeholder="Например: Язык вражды — ноябрь" />
        </label>
        <label>
          Описание, необязательно
          <br />
          <input name="description" size={70} />
        </label>
        <button type="submit">Создать</button>
      </form>
    </main>
  );
}
