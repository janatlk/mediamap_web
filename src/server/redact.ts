import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import sharp from "sharp";

import type { Prisma } from "@/generated/prisma";
import { db } from "@/lib/db";
import { ruleFor } from "@/lib/attachment-rules";
import { ATTACHMENT_KIND } from "@/lib/enums";
import { mlServiceUrl } from "./ml-service";
import { adopt, ensureTempDir, filePath, put, remove, tempFile } from "./storage";

/*
  Размытие личных данных на приложенных снимках.

  Правило редакции (декабрь 2026): на сайте у снимков закрыты имена, ники,
  аватарки, лица, телефоны и почты ВСЕХ людей и аккаунтов — авторов,
  комментаторов, лайкнувших, страниц мошенников. Открыты названия СМИ и
  госорганов и лица известных на всю страну людей, когда пост о них.

  Как это делается:
    1. scripts/redact/detect.py находит строки текста (Tesseract) и лица
       (OpenCV) с точными координатами;
    2. ML-сервис (/redact) смотрит на снимок и решает, что из найденного —
       личные данные, и добавляет то, что распознавание пропустило;
    3. здесь из этого собираются прямоугольники и рисуется размытая копия.

  Автоматика — черновик: в панели проверяющий видит прямоугольники, правит
  их и только потом открывает снимок. Посетитель получает только копию,
  оригинал остаётся сотрудникам и самому заявителю.

  У видео картинку не трогаем, но и его посетитель получает копией — без
  метаданных: телефон пишет в файл координаты съёмки (см. cleanVideo).
*/

export type Box = [number, number, number, number];

type Detected = {
  width: number;
  height: number;
  lines: { id: number; text: string; box: Box; words: { text: string; box: Box }[] }[];
  faces: Box[];
  missing: string[];
  error?: string;
};

type Decision = {
  lines: { id: number; text: string }[];
  faces: number[];
  extra: { text: string; box: Box }[];
};

const DETECT = path.join(process.cwd(), "scripts", "redact", "detect.py");

/** Запуск поиска. null — скрипта, python или картинки нет. */
function detect(file: string): Promise<Detected | null> {
  return new Promise((done) => {
    let out = "";
    const child = spawn("python3", [DETECT, file], { stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("error", () => {
      clearTimeout(timer);
      done(null);
    });
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(out) as Detected;
        done(parsed.error || !parsed.width ? null : parsed);
      } catch {
        done(null);
      }
    });
  });
}

async function decide(data: Buffer, mime: string, found: Detected): Promise<Decision | null> {
  const base = mlServiceUrl();
  if (!base) return null;
  try {
    const response = await fetch(`${base}/redact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image_base64: data.toString("base64"),
        image_mime: mime,
        width: found.width,
        height: found.height,
        lines: found.lines.map((line) => ({ id: line.id, text: line.text })),
        faces: found.faces.map((box, id) => ({ id, box })),
      }),
      signal: AbortSignal.timeout(150_000),
      cache: "no-store",
    });
    if (!response.ok) return null;
    return (await response.json()) as Decision;
  } catch {
    return null;
  }
}

const clean = (word: string) => word.toLowerCase().replace(/^[^\p{L}\p{N}@+]+|[^\p{L}\p{N}]+$/gu, "");

/** Из ответа модели — прямоугольники на снимке. */
export function boxesFrom(found: Detected, decision: Decision): Box[] {
  const boxes: Box[] = [];
  const byId = new Map(found.lines.map((line) => [line.id, line]));

  for (const part of decision.lines) {
    const line = byId.get(part.id);
    if (!line) continue;

    // Только сами имена внутри строки, а не всю строку: текст поста
    // размывать незачем. Не нашли слов — закрываем строку целиком.
    const wanted = new Set(part.text.split(/\s+/).map(clean).filter(Boolean));
    const words = line.words.filter((word) => wanted.has(clean(word.text)));
    const hits = words.length ? words.map((word) => word.box) : [line.box];
    boxes.push(...hits);

    // Аватарка: круглая картинка слева от имени. Ставим квадрат с запасом
    // левее первого закрытого слова — если там вообще есть место.
    const first = hits.reduce((a, b) => (b[0] < a[0] ? b : a));
    const side = Math.max(28, Math.round(first[3] * 3.4));
    const left = first[0] - side - Math.round(first[3] * 0.4);
    if (left >= 0 && first[0] < found.width * 0.4) {
      const centre = first[1] + first[3] / 2 + first[3] * 0.4;
      boxes.push([left, Math.max(0, Math.round(centre - side / 2)), side, side]);
    }
  }

  for (const index of decision.faces) {
    const face = found.faces[index];
    if (face) boxes.push(face);
  }

  // Что модель увидела сама. Её координаты приблизительные — запас щедрый.
  for (const item of decision.extra) {
    const [x, y, w, h] = item.box;
    const padX = Math.round(w * 0.15) + 6;
    const padY = Math.round(h * 0.35) + 4;
    boxes.push([x - padX, y - padY, w + padX * 2, h + padY * 2]);
  }

  return boxes.map((box) => fit(box, found.width, found.height)).filter((box) => box[2] > 2 && box[3] > 2);
}

/** Прямоугольник с небольшим запасом и в пределах снимка. */
function fit([x, y, w, h]: Box, width: number, height: number): Box {
  const pad = Math.max(2, Math.round(Math.min(w, h) * 0.2));
  const x0 = Math.max(0, Math.round(x - pad));
  const y0 = Math.max(0, Math.round(y - pad));
  const x1 = Math.min(width, Math.round(x + w + pad));
  const y1 = Math.min(height, Math.round(y + h + pad));
  return [x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0)];
}

/*
  Размытая копия: каждый прямоугольник сначала крупно пикселизуется, потом
  размывается. Одно размытие по Гауссу при желании частично обращают, а
  после пикселизации восстанавливать нечего.
*/
export async function render(source: string, boxes: Box[]): Promise<Buffer> {
  // failOn: "none" — снимки с телефона бывают недописаны в конце («Premature
  // end of JPEG»); браузер их показывает, и мы должны уметь их размыть.
  //
  // Размеры берём у повёрнутой картинки. metadata() отвечает про файл до
  // поворота: у портретного фото с телефона ширина и высота оказывались
  // перепутаны, рамки обрезались по чужому краю, и низ оставался открытым.
  const { data: base, info } = await sharp(source, { failOn: "none" })
    .rotate()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;

  const patches = await Promise.all(
    boxes.flatMap(([x, y, w, h]) => {
      // Наружу округляем, а не внутрь: лишний пиксель размытия безвреден.
      const left = Math.max(0, Math.floor(x));
      const top = Math.max(0, Math.floor(y));
      const bw = Math.min(width, Math.ceil(x + w)) - left;
      const bh = Math.min(height, Math.ceil(y + h)) - top;
      return bw > 0 && bh > 0 ? [patch(base, left, top, bw, bh)] : [];
    }),
  );

  // Метаданные sharp по умолчанию не переносит: EXIF и координаты съёмки
  // остаются в оригинале. Белая подложка — для прозрачных PNG: в JPEG
  // прозрачности нет, и без неё фон стал бы чёрным.
  return sharp(base).composite(patches).flatten({ background: "#ffffff" }).jpeg({ quality: 88 }).toBuffer();
}

async function patch(base: Buffer, left: number, top: number, width: number, height: number) {
  const cell = Math.max(6, Math.round(Math.min(width, height) / 6));
  const tiny = await sharp(base)
    .extract({ left, top, width, height })
    .resize(Math.max(1, Math.round(width / cell)), Math.max(1, Math.round(height / cell)), { kernel: "nearest" })
    .toBuffer();
  const input = await sharp(tiny)
    .resize(width, height, { kernel: "nearest" })
    .blur(Math.max(2, cell / 2))
    .toBuffer();
  return { input, left, top };
}

/*
  Видео без метаданных.

  Поток не пережимаем (-c copy): качество прежнее, а работа сводится к
  переписыванию файла. Поворот портретного видео лежит не в метаданных, а в
  матрице дорожки, и при копировании остаётся на месте.
*/
const CONTAINERS: Record<string, { demuxer: string; muxer: string }> = {
  "video/mp4": { demuxer: "mov", muxer: "mp4" },
  "video/quicktime": { demuxer: "mov", muxer: "mov" },
  "video/webm": { demuxer: "matroska", muxer: "webm" },
};

/** Аргументы ffmpeg для чистой копии. null — такой тип видео не принимаем. */
export function cleanVideoArgs(
  mime: string,
  source: string,
  target: string,
  audio = "0:a?",
): string[] | null {
  const container = CONTAINERS[mime];
  if (!container) return null;

  return [
    "-nostdin", "-y", "-loglevel", "error",
    // Тип файла назвал приславший. Формат задаём сами и пускаем только к
    // диску: под видом mp4 мог приехать плейлист, который уводит ffmpeg
    // читать чужие адреса и файлы сервера.
    "-protocol_whitelist", "file", "-f", container.demuxer, "-i", source,
    // Только картинка и звук. Дорожки данных не берём: телефоны и камеры
    // пишут туда координаты по ходу съёмки. Большая V — без вложенной
    // обложки: это отдельный JPEG, и у него бывает собственный EXIF.
    "-map", "0:V", "-map", audio,
    "-map_metadata", "-1", "-map_metadata:s", "-1", "-map_chapters", "-1",
    "-c", "copy",
    // Оглавление в начало: иначе браузер ждёт конца файла, чтобы начать.
    ...(container.muxer === "webm" ? [] : ["-movflags", "+faststart"]),
    "-f", container.muxer, target,
  ];
}

const VIDEO_TIMEOUT = 60_000;

function ffmpeg(args: string[]): Promise<boolean> {
  return new Promise((done) => {
    const child = spawn("ffmpeg", args, { stdio: "ignore" });
    const timer = setTimeout(() => child.kill("SIGKILL"), VIDEO_TIMEOUT);
    child.on("error", () => {
      clearTimeout(timer);
      done(false);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done(code === 0);
    });
  });
}

/**
 * Пишет в target копию видео без метаданных. false — не вышло.
 *
 * Вторая попытка — только с первой звуковой дорожкой: новые айфоны кладут
 * рядом с обычным звуком пространственный, ffmpeg его не знает и
 * отказывается от всего файла. Браузер играет всё равно первую.
 */
export async function cleanVideo(mime: string, source: string, target: string): Promise<boolean> {
  for (const audio of ["0:a?", "0:a:0?"]) {
    const args = cleanVideoArgs(mime, source, target, audio);
    if (!args) return false;
    if (await ffmpeg(args)) return true;
  }
  return false;
}

/** Условие, при котором запись ещё в силе: снимок с тех пор не меняли. */
type Guard = Pick<Prisma.AttachmentWhereInput, "redactBoxes" | "redactBy" | "redactedAt">;

/*
  Подменяет публичную копию: новый файл (он уже в хранилище, под key) →
  строка в базе → удаление старого.
  Порядок важен: оборвись всё посередине, останется лишний файл, а не
  строка, ведущая в пустоту.

  Запись идёт с условием на прежний redactKey. Иначе две одновременные
  записи прочли бы один и тот же старый ключ, и файл проигравшей остался
  бы лежать навсегда. Если сменился только ключ — пробуем ещё раз; если
  не выполняется guard — уступаем и убираем за собой. false — уступили.
*/
async function swapCopy(
  id: string,
  key: string,
  guard: Guard = {},
  data: Prisma.AttachmentUpdateManyMutationInput = {},
): Promise<boolean> {
  try {
    for (;;) {
      const row = await db.attachment.findFirst({ where: { id, ...guard }, select: { redactKey: true } });
      if (!row) {
        await remove(key);
        return false;
      }
      const { count } = await db.attachment.updateMany({
        where: { id, ...guard, redactKey: row.redactKey },
        data: { ...data, redactKey: key },
      });
      if (count) {
        if (row.redactKey) await remove(row.redactKey);
        return true;
      }
    }
  } catch (error) {
    await remove(key);
    throw error;
  }
}

/**
 * Сохраняет прямоугольники и копию.
 *
 * Копия нужна и при пустом списке: закрывать на снимке нечего, но в самом
 * файле остаются EXIF и координаты съёмки, поэтому оригинал наружу не идёт
 * никогда. false — запись не состоялась: файла нет или guard не выполнен.
 */
export async function applyBoxes(
  id: string,
  boxes: Box[],
  by: "auto" | "manual",
  guard: Guard = {},
): Promise<boolean> {
  const file = await db.attachment.findUnique({ where: { id }, select: { key: true } });
  if (!file) return false;

  return swapCopy(id, await put(await render(filePath(file.key), boxes), "jpg"), guard, {
    redactBoxes: JSON.stringify(boxes),
    redactedAt: new Date(),
    redactBy: by,
  });
}

export type CopyResult = "same" | "changed" | "skipped" | "failed";

/**
 * Перерисовывает копию по уже сохранённым прямоугольникам, без модели.
 *
 * Сами прямоугольники, redactBy и redactedAt не трогает: решение прежнее,
 * меняется только файл. Копия и так верная — «same», ничего не пишем;
 * поэтому повторный запуск безвреден. Без apply только говорит, что было бы.
 */
export async function regenerateCopy(id: string, { apply = false } = {}): Promise<CopyResult> {
  const file = await db.attachment.findUnique({
    where: { id },
    select: { key: true, kind: true, redactBoxes: true, redactKey: true },
  });
  if (!file || file.kind !== ATTACHMENT_KIND.IMAGE || file.redactBoxes === null) return "skipped";

  // Испорченный список — не то же, что пустой: по нему вышла бы копия без
  // размытия. Такой снимок остаётся закрытым, пока его не разберут заново.
  const boxes = strictBoxes(file.redactBoxes);
  if (!boxes) return "failed";

  const copy = await render(filePath(file.key), boxes);
  const old = file.redactKey ? await readFile(filePath(file.redactKey)).catch(() => null) : null;
  if (old?.equals(copy)) return "same";
  if (!apply) return "changed";

  // Пока рисовали, прямоугольники могли поправить — тогда копия устарела.
  return (await swapCopy(id, await put(copy, "jpg"), { redactBoxes: file.redactBoxes })) ? "changed" : "skipped";
}

/** Делает видео копию без метаданных и записывает её ключ. */
async function makeVideoCopy(id: string, file: { key: string; mime: string }): Promise<void> {
  const rule = ruleFor(file.mime);
  if (!rule) return;

  await ensureTempDir();
  const temp = tempFile(randomUUID());
  try {
    if (!(await cleanVideo(file.mime, filePath(file.key), temp))) {
      throw new Error("ffmpeg не справился или не установлен");
    }
    await swapCopy(id, await adopt(temp, rule.ext));
  } finally {
    await rm(temp, { force: true });
  }
}

const making = new Map<string, Promise<string | null>>();

/**
 * Ключ публичной копии. null — показывать посетителю нечего.
 *
 * До декабря 2026 при пустом списке копию не делали и отдавали оригинал.
 * Для таких строк рисуем её при первом обращении: иначе между выкладкой и
 * запуском scripts/regenerate-redacted.ts эти снимки пропали бы с сайта.
 * Одновременные запросы ждут одну и ту же работу, а не рисуют каждый свою.
 *
 * Видео копируем так же, при первом обращении. Для него непустой redactKey
 * значит «метаданные сняты», а не «размыто»: redactBoxes остаётся пустым.
 */
export function publicCopy(id: string): Promise<string | null> {
  const running = making.get(id);
  if (running) return running;

  const work = (async () => {
    const select = { redactKey: true, kind: true, key: true, mime: true } as const;
    const file = await db.attachment.findUnique({ where: { id }, select });
    if (!file || file.redactKey) return file?.redactKey ?? null;
    if (file.kind === ATTACHMENT_KIND.VIDEO) await makeVideoCopy(id, file);
    else await regenerateCopy(id, { apply: true });
    return (await db.attachment.findUnique({ where: { id }, select }))?.redactKey ?? null;
  })()
    .catch((error) => {
      console.error(`публичная копия: не вышла для файла ${id}`, error);
      return null;
    })
    .finally(() => making.delete(id));

  making.set(id, work);
  return work;
}

export type RedactResult = "done" | "skipped" | "failed";

/*
  Снимок, уже повёрнутый как на экране.

  Поиск, модель и редактор обязаны говорить об одних и тех же пикселях.
  OpenCV и браузер поворот из EXIF учитывают, а модели уходил исходный
  файл — и увидит ли она его повёрнутым, от нас не зависело. Поэтому
  повёрнутый снимок выпрямляем заранее и даём всем один и тот же.
*/
async function withUpright<T>(
  source: string,
  mime: string,
  use: (file: string, mime: string) => Promise<T>,
): Promise<T> {
  const { orientation = 1 } = await sharp(source, { failOn: "none" }).metadata();
  if (orientation === 1) return use(source, mime);

  const dir = await mkdtemp(path.join(tmpdir(), "redact-"));
  try {
    const file = path.join(dir, "upright.jpg");
    await sharp(source, { failOn: "none" })
      .rotate()
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 92 })
      .toFile(file);
    return await use(file, "image/jpeg");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Полный автопрогон для одного файла.
 *
 * Ручную правку не затирает: если проверяющий уже поправил прямоугольники,
 * автоматика молчит, пока её не попросят явно (force).
 *
 * Модель думает до нескольких минут, и за это время снимок могли поправить
 * руками. Поэтому пишем, только если он всё ещё такой, каким был в начале;
 * force разрешает затереть прежнюю правку, но не сделанную уже после.
 */
export async function redactAttachment(id: string, { force = false } = {}): Promise<RedactResult> {
  const file = await db.attachment.findUnique({
    where: { id },
    select: { key: true, kind: true, mime: true, redactBoxes: true, redactBy: true, redactedAt: true },
  });
  if (!file || file.kind !== ATTACHMENT_KIND.IMAGE) return "skipped";
  if (file.redactBy === "manual" && !force) return "skipped";

  const boxes = await withUpright(filePath(file.key), file.mime, async (source, mime) => {
    const found = await detect(source);
    const decision = found && (await decide(await readFile(source), mime, found));
    return decision ? boxesFrom(found, decision) : null;
  });
  if (!boxes) return "failed";

  const { redactBoxes, redactBy, redactedAt } = file;
  return (await applyBoxes(id, boxes, "auto", { redactBoxes, redactBy, redactedAt })) ? "done" : "skipped";
}

/** Все снимки сообщения — после подачи, в фоне. */
export async function redactReport(reportId: number): Promise<void> {
  const files = await db.attachment.findMany({
    where: { reportId, kind: ATTACHMENT_KIND.IMAGE, redactBoxes: null },
    select: { id: true },
  });
  for (const file of files) {
    const result = await redactAttachment(file.id).catch(() => "failed" as const);
    if (result === "failed") console.warn(`размытие: не вышло для файла ${file.id}`);
  }
}

const isBox = (box: unknown): box is Box =>
  Array.isArray(box) && box.length === 4 && box.every((n) => Number.isFinite(n));

/** Список целиком или null, если в нём хоть что-то не прямоугольник. */
function strictBoxes(raw: string): Box[] | null {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) && value.every(isBox) ? value : null;
  } catch {
    return null;
  }
}

export const parseBoxes = (raw: string | null): Box[] | null => {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter(isBox) : [];
  } catch {
    return [];
  }
};
