import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

/*
  Хранилище приложенных файлов.

  Сейчас это папка на диске, потом станет ведро в R2. Наружу торчат три
  функции, и ни одна не обещает, что ключ — это путь: снаружи он просто
  строка. Так переезд будет переписыванием одного файла, а не поиском по
  всему проекту, где мы склеили путь руками.

  Папка лежит вне public намеренно. В public раздаёт сам Next, без единой
  проверки, — и снимки из ещё не рассмотренных сообщений оказались бы
  открыты всем, у кого есть ссылка. Раздаёт их наш обработчик, он же
  решает, кому можно.
*/

const ROOT = path.join(process.cwd(), "uploads");

/** Ключ вида 2026-08/9f8e…c1.jpg. Имя случайное: присланному верить нельзя. */
function makeKey(ext: string): string {
  const now = new Date();
  const folder = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  return `${folder}/${randomUUID()}.${ext}`;
}

/** Кладёт файл в хранилище и возвращает ключ, по которому его потом найти. */
export async function put(data: Buffer, ext: string): Promise<string> {
  const key = makeKey(ext);
  const target = path.join(ROOT, key);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, data);
  return key;
}

/*
  Недогруженные файлы.

  Большой файл приезжает кусками (см. src/app/api/admin/fund/upload), и
  куски копятся во временном файле внутри того же хранилища — тогда
  готовый файл переезжает на место переименованием, а не копированием
  ста мегабайт.
*/
const TEMP = "tmp";

/** Путь к временному файлу загрузки. id — проверенный UUID, не имя из запроса. */
export const tempFile = (id: string): string => {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error(`Плохой номер загрузки: ${id}`);
  return resolve(`${TEMP}/${id}.part`);
};

export async function ensureTempDir(): Promise<void> {
  await mkdir(resolve(TEMP), { recursive: true });
}

/** Переносит догруженный временный файл в хранилище и возвращает ключ. */
export async function adopt(temp: string, ext: string): Promise<string> {
  const key = makeKey(ext);
  await moveTo(temp, key);
  return key;
}

/**
 * Переносит временный файл под заранее известный ключ.
 *
 * Переименование мгновенное: читающий видит либо готовый файл, либо
 * никакого, но не половину.
 */
export async function moveTo(temp: string, key: string): Promise<void> {
  const target = resolve(key);
  await mkdir(path.dirname(target), { recursive: true });
  await rename(temp, target);
}

/** Размер файла в байтах. null — файла нет. */
export async function sizeOf(key: string): Promise<number | null> {
  try {
    return (await stat(resolve(key))).size;
  } catch {
    return null;
  }
}

/**
 * Поток на чтение по ключу.
 *
 * Именно поток, а не Buffer: видео на тридцать мегабайт незачем целиком
 * поднимать в память ради того, чтобы тут же отдать его в сеть.
 */
export function read(key: string): ReturnType<typeof createReadStream> {
  return createReadStream(resolve(key));
}

/**
 * Путь к файлу на диске. Нужен тем, кто читает файл кусками: отдача видео
 * просит у потока диапазон байт, а не весь файл целиком.
 */
export const filePath = (key: string): string => resolve(key);

/** Убирает файл. Молчит, если его уже нет: результат всё равно нужный. */
export async function remove(key: string): Promise<void> {
  try {
    await unlink(resolve(key));
  } catch {
    // Файла нет — значит удалять нечего.
  }
}

/*
  Ключ приходит из базы, но пусть он хоть трижды свой: собранный путь
  обязан остаться внутри ROOT. Одного "../../.env" в ключе достаточно,
  чтобы обработчик начал раздавать что попало с диска.
*/
function resolve(key: string): string {
  const target = path.resolve(ROOT, key);
  if (target !== ROOT && !target.startsWith(ROOT + path.sep)) {
    throw new Error(`Ключ ведёт наружу хранилища: ${key}`);
  }
  return target;
}
