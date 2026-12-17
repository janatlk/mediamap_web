import Link from "next/link";

import { db } from "@/lib/db";
import { requireStaff } from "@/lib/guard";
import { addCategory, addGuideline, removeCategory, renameCategory } from "@/server/collect-actions";

export const metadata = { title: "Категории разметки" };
export const dynamic = "force-dynamic";

/*
  Категории разметки и версии инструкции.

  Категории общие для всех проектов: один и тот же датасет собирается из
  разных проектов, и метки у них должны совпадать. Версия инструкции — то,
  по чему размечали: каждая оценка запоминает версию, действовавшую в
  момент разметки, как требует ТЗ.
*/

export default async function CategoriesPage({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  await requireStaff();
  const { err } = await searchParams;

  const [categories, guidelines] = await Promise.all([
    db.collectCategory.findMany({ orderBy: [{ position: "asc" }, { id: "asc" }] }),
    db.collectGuideline.findMany({ orderBy: { id: "desc" } }),
  ]);

  const roots = categories.filter((category) => !category.parentId);
  const childrenOf = (parentId: number) => categories.filter((category) => category.parentId === parentId);

  const row = (category: (typeof categories)[number], depth: number) => (
    <li key={category.id}>
      <form action={renameCategory} style={{ display: "inline" }}>
        <input type="hidden" name="id" value={category.id} />
        <input name="name" defaultValue={category.name} size={depth ? 30 : 34} />{" "}
        <button type="submit">Переименовать</button>
      </form>{" "}
      <form action={removeCategory} style={{ display: "inline" }}>
        <input type="hidden" name="id" value={category.id} />
        <button type="submit" className="danger">
          Удалить
        </button>
      </form>
      {childrenOf(category.id).length ? <ul>{childrenOf(category.id).map((child) => row(child, depth + 1))}</ul> : null}
    </li>
  );

  return (
    <main className="panel">
      <p>
        <Link href="/admin/collect">← Сбор данных</Link>
      </p>
      <h1>Категории и инструкции разметки</h1>
      {err ? <p className="error">{err}</p> : null}

      <h2>Категории</h2>
      {roots.length ? <ul>{roots.map((category) => row(category, 0))}</ul> : <p className="note">Категорий пока нет.</p>}
      <p className="note">
        Удаление категории не стирает старые оценки: в выгрузке на её месте останется номер.
      </p>

      <form action={addCategory}>
        <label>
          Новая категория
          <br />
          <input name="name" size={40} required placeholder="Язык вражды" />
        </label>
        <label>
          Подкатегория для
          <br />
          <select name="parentId" defaultValue="">
            <option value="">— это верхний уровень —</option>
            {roots.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit">Добавить</button>
      </form>

      <h2>Версии инструкции</h2>
      <p className="note">
        Действует последняя. Новую версию заводите, когда меняются правила разметки: старые
        оценки сохранят ту версию, по которой делались.
      </p>
      {guidelines.length ? (
        <ul>
          {guidelines.map((guideline, index) => (
            <li key={guideline.id}>
              <b>{guideline.version}</b>
              {index === 0 ? " · действует" : ""}
              {guideline.note ? ` — ${guideline.note}` : ""}
            </li>
          ))}
        </ul>
      ) : (
        <p className="note">Версий нет — оценки сохраняются без отметки версии.</p>
      )}
      <form action={addGuideline}>
        <label>
          Версия
          <br />
          <input name="version" size={12} required placeholder="v3" />
        </label>
        <label>
          Что изменилось
          <br />
          <input name="note" size={60} />
        </label>
        <button type="submit">Добавить версию</button>
      </form>
    </main>
  );
}
