"use server";

import { after } from "next/server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { db } from "@/lib/db";
import { requireStaff } from "@/lib/guard";
import { channelName } from "@/lib/collect/telegram-parse";
import { parseQuery, QueryError } from "@/lib/collect/query";
import { classify, mlEnabled } from "./ml-service";
import { PLATFORMS } from "./collect/sources";
import { runProject, RunBusy } from "./collect/run";
import { refusalReason } from "./safe-fetch";

/*
  Действия раздела «Сбор данных».

  Доступ — любой сотрудник панели: размечать будут эксперты, у которых нет
  прав редактора сайта. Каждое действие проверяет доступ само: серверное
  действие вызывается по своему адресу, минуя страницу.

  Ошибки возвращаются в адрес страницы (?err=…), а не исключением: форма
  простая, без клиентского кода, и человек должен увидеть, что не так, на
  той же странице.
*/

const back = (path: string, error?: string): never =>
  redirect(error ? `${path}${path.includes("?") ? "&" : "?"}err=${encodeURIComponent(error)}` : path);

const id = (form: FormData, key = "id") => {
  const value = Number(form.get(key));
  if (!Number.isInteger(value) || value <= 0) throw new Error("нет номера");
  return value;
};

const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

const projectPath = (projectId: number) => `/admin/collect/${projectId}`;

// --- Проекты -----------------------------------------------------------------

export async function createProject(form: FormData) {
  await requireStaff();
  const name = text(form, "name");
  if (!name) back("/admin/collect", "Назовите проект");
  const project = await db.collectProject.create({
    data: { name: name.slice(0, 120), description: text(form, "description").slice(0, 500) || null },
  });
  redirect(projectPath(project.id));
}

export async function updateProject(form: FormData) {
  await requireStaff();
  const projectId = id(form);
  const since = text(form, "since");
  const date = since ? new Date(`${since}T00:00:00+06:00`) : null;
  await db.collectProject.update({
    where: { id: projectId },
    data: {
      autoRun: form.get("autoRun") === "on",
      since: date && !Number.isNaN(date.getTime()) ? date : null,
    },
  });
  revalidatePath(projectPath(projectId), "page");
  back(projectPath(projectId));
}

export async function deleteProject(form: FormData) {
  await requireStaff();
  const projectId = id(form);
  if (text(form, "confirm") !== "удалить") back(projectPath(projectId), "Чтобы удалить проект, впишите слово «удалить»");
  await db.collectProject.delete({ where: { id: projectId } });
  redirect("/admin/collect");
}

// --- Источники ---------------------------------------------------------------

const platform = z.enum(Object.keys(PLATFORMS) as [keyof typeof PLATFORMS, ...(keyof typeof PLATFORMS)[]]);

export async function addSource(form: FormData) {
  await requireStaff();
  const projectId = id(form, "projectId");
  const parsed = platform.safeParse(text(form, "platform"));
  if (!parsed.success) back(projectPath(projectId), "Выберите площадку");
  const kind = parsed.data!;
  let handle = text(form, "handle");
  let name = text(form, "name");

  if (kind === "rss") {
    if (!/^https?:\/\/\S+$/.test(handle)) back(projectPath(projectId), "Нужен адрес ленты, начиная с https://");
    const refusal = await refusalReason(handle);
    if (refusal) back(projectPath(projectId), refusal);
  } else if (kind === "telegram") {
    const channel = channelName(handle);
    if (!channel) back(projectPath(projectId), "Не похоже на публичный канал: нужен @имя или ссылка t.me/имя");
    handle = channel!;
  } else if (kind === "youtube_channel") {
    const match = /(UC[\w-]{22})/.exec(handle);
    if (!match) back(projectPath(projectId), "Нужен id канала YouTube: начинается с UC, 24 знака");
    handle = match![1];
  } else {
    handle = "";
  }

  if (!name) name = kind === "youtube_search" ? "Поиск YouTube" : handle;
  await db.collectSource.create({ data: { projectId, platform: kind, handle, name: name.slice(0, 120) } });
  revalidatePath(projectPath(projectId), "page");
  back(projectPath(projectId));
}

export async function toggleSource(form: FormData) {
  await requireStaff();
  const source = await db.collectSource.findUniqueOrThrow({ where: { id: id(form) } });
  await db.collectSource.update({ where: { id: source.id }, data: { enabled: !source.enabled } });
  back(projectPath(source.projectId));
}

export async function removeSource(form: FormData) {
  await requireStaff();
  const source = await db.collectSource.findUniqueOrThrow({ where: { id: id(form) } });
  const count = await db.collectRecord.count({ where: { sourceId: source.id } });
  if (count > 0 && text(form, "confirm") !== "да") {
    back(projectPath(source.projectId), `У источника ${count} записей — они удалятся вместе с ним. Выключите его вместо удаления.`);
  }
  await db.collectSource.delete({ where: { id: source.id } });
  back(projectPath(source.projectId));
}

// --- Запросы -----------------------------------------------------------------

export async function addQuery(form: FormData) {
  await requireStaff();
  const projectId = id(form, "projectId");
  const expression = text(form, "expression");
  try {
    parseQuery(expression);
  } catch (error) {
    if (error instanceof QueryError) back(projectPath(projectId), `Запрос не разобран: ${error.message}`);
    throw error;
  }
  await db.collectQuery.create({
    data: {
      projectId,
      expression: expression.slice(0, 2000),
      name: (text(form, "name") || expression).slice(0, 120),
      wordForms: form.get("wordForms") === "on",
    },
  });
  back(projectPath(projectId));
}

export async function toggleQuery(form: FormData) {
  await requireStaff();
  const query = await db.collectQuery.findUniqueOrThrow({ where: { id: id(form) } });
  await db.collectQuery.update({ where: { id: query.id }, data: { enabled: !query.enabled } });
  back(projectPath(query.projectId));
}

export async function removeQuery(form: FormData) {
  await requireStaff();
  const query = await db.collectQuery.findUniqueOrThrow({ where: { id: id(form) } });
  await db.collectQuery.delete({ where: { id: query.id } });
  back(projectPath(query.projectId));
}

// --- Запуск ------------------------------------------------------------------

/*
  Сбор идёт после ответа страницы (after): обход нескольких каналов занимает
  минуты, и держать человека перед крутящейся кнопкой незачем. Страница
  показывает запуск со статусом «идёт», обновите — увидите итог.
*/
export async function startRun(form: FormData) {
  const user = await requireStaff();
  const projectId = id(form);
  const busy = await db.collectRun.findFirst({
    where: { projectId, status: "running", startedAt: { gt: new Date(Date.now() - 30 * 60 * 1000) } },
  });
  if (busy) back(projectPath(projectId), "Сбор по этому проекту уже идёт");

  after(async () => {
    try {
      await runProject(projectId, user.email);
    } catch (error) {
      if (!(error instanceof RunBusy)) console.error("сбор не удался", error);
    }
  });
  back(`${projectPath(projectId)}?started=1`);
}

// --- Категории и инструкции --------------------------------------------------

export async function addCategory(form: FormData) {
  await requireStaff();
  const name = text(form, "name");
  if (!name) back("/admin/collect/categories", "Назовите категорию");
  const parentId = Number(form.get("parentId")) || null;
  await db.collectCategory.create({ data: { name: name.slice(0, 120), parentId } });
  back("/admin/collect/categories");
}

export async function renameCategory(form: FormData) {
  await requireStaff();
  const name = text(form, "name");
  if (!name) back("/admin/collect/categories", "Название не может быть пустым");
  await db.collectCategory.update({ where: { id: id(form) }, data: { name: name.slice(0, 120) } });
  back("/admin/collect/categories");
}

export async function removeCategory(form: FormData) {
  await requireStaff();
  await db.collectCategory.delete({ where: { id: id(form) } });
  back("/admin/collect/categories");
}

export async function addGuideline(form: FormData) {
  await requireStaff();
  const version = text(form, "version");
  if (!version) back("/admin/collect/categories", "Укажите версию инструкции");
  const exists = await db.collectGuideline.findUnique({ where: { version } });
  if (exists) back("/admin/collect/categories", "Такая версия уже есть");
  await db.collectGuideline.create({ data: { version: version.slice(0, 40), note: text(form, "note").slice(0, 500) || null } });
  back("/admin/collect/categories");
}

// --- Разметка ----------------------------------------------------------------

const currentGuideline = async () =>
  (await db.collectGuideline.findFirst({ orderBy: { id: "desc" }, select: { version: true } }))?.version ?? null;

export async function annotate(form: FormData) {
  const user = await requireStaff();
  const recordId = id(form, "recordId");
  const categories = form
    .getAll("category")
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0);
  const returnTo = text(form, "returnTo") || "/admin/collect";

  const record = await db.collectRecord.findUniqueOrThrow({ where: { id: recordId }, select: { id: true } });
  await db.collectAnnotation.create({
    data: {
      recordId: record.id,
      userId: user.id,
      userEmail: user.email,
      categories: JSON.stringify(categories),
      guideline: await currentGuideline(),
      note: text(form, "note").slice(0, 1000) || null,
    },
  });

  const language = text(form, "language");
  await db.collectRecord.update({
    where: { id: record.id },
    data: {
      status: form.get("exclude") === "on" ? "excluded" : "annotated",
      ...(["ru", "ky", "mixed", "unknown"].includes(language)
        ? { language, languageManual: true, languageConfidence: 1 }
        : {}),
    },
  });
  back(`${returnTo}#r${record.id}`);
}

/*
  Предложение модели. Не заменяет оценку эксперта, а ложится рядом с
  пометкой origin = ai: эксперт видит его и решает сам. Категорию модель
  выбирает только из тех, что заведены в разделе, — по совпадению названия
  с её выводом. Не нашлось подходящей — предложение остаётся текстом.
*/
const AI_NAMES: Record<string, string[]> = {
  "hate-speech": ["язык вражды", "вражд"],
  "digital-fraud": ["мошенничество", "мошеннич", "скам"],
  disinformation: ["дезинформация", "дезинформ"],
  unclear: ["нейтральн", "нет нарушения"],
};

export async function suggestAi(form: FormData) {
  const user = await requireStaff();
  const recordId = id(form, "recordId");
  const returnTo = text(form, "returnTo") || "/admin/collect";
  if (!mlEnabled()) back(returnTo, "Сервис разбора не подключён");

  const record = await db.collectRecord.findUniqueOrThrow({
    where: { id: recordId },
    select: { id: true, textOriginal: true },
  });

  let verdict;
  try {
    verdict = await classify({ content_type: "text", text: record.textOriginal, source: "moderator" });
  } catch {
    back(returnTo, "Сервис разбора не ответил, попробуйте позже");
  }

  const categories = await db.collectCategory.findMany({ select: { id: true, name: true } });
  const hints = AI_NAMES[verdict!.slug] ?? [];
  const match = categories.find((category) => hints.some((hint) => category.name.toLowerCase().includes(hint)));

  await db.collectAnnotation.create({
    data: {
      recordId: record.id,
      userId: user.id,
      userEmail: "модель",
      origin: "ai",
      categories: JSON.stringify(match ? [match.id] : []),
      guideline: await currentGuideline(),
      note: `${verdict!.slug} · ${Math.round(verdict!.confidence * 100)}% · ${verdict!.explanation}`.slice(0, 1000),
    },
  });
  back(`${returnTo}#r${record.id}`);
}
