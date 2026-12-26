import { LIMITS, maxBytesFor, ruleFor } from "@/lib/attachment-rules";

/*
  Что взять из принесённых файлов, а чему отказать.

  Правила те же, что у сервера (server/attachments.ts), и нужны они здесь не
  для защиты, а ради заполненной формы: слишком большой запрос обрывается ещё
  до нашего кода, ответить ошибкой у поля уже некому, и всё набранное
  пропадает.
*/

/**
 * Запас под остальную форму.
 *
 * Потолок запроса в next.config.ts равен TOTAL_BYTES, но считает он всё тело:
 * рассказ, заголовки частей, прошлый ответ сервера. Файлы ровно на сорок
 * восемь мегабайт в него уже не пролезают.
 */
const FORM_RESERVE = 256 * 1024;

export const FILES_BUDGET = LIMITS.TOTAL_BYTES - FORM_RESERVE;

export type Refusal = "wrongType" | "tooBig" | "tooMany" | "tooHeavy";

/** Один и тот же файл, приложенный дважды. */
const same = (a: File, b: File) =>
  a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;

/**
 * Новый набор и первая причина отказа, если взяли не всё.
 *
 * Негодный файл не отменяет остальные: из пяти снимков и одного PDF
 * приложатся пять снимков. Повтор и пустой файл пропускаем молча.
 */
export function pickFiles(
  have: File[],
  incoming: File[],
): { files: File[]; refused: Refusal | null } {
  const files = [...have];
  let total = have.reduce((sum, file) => sum + file.size, 0);
  let refused: Refusal | null = null;

  for (const file of incoming) {
    if (file.size === 0 || files.some((taken) => same(taken, file))) continue;

    const rule = ruleFor(file.type);
    const reason: Refusal | null = !rule
      ? "wrongType"
      : file.size > maxBytesFor(rule.kind)
        ? "tooBig"
        : files.length >= LIMITS.FILES
          ? "tooMany"
          : total + file.size > FILES_BUDGET
            ? "tooHeavy"
            : null;

    if (reason) {
      refused ??= reason;
      continue;
    }

    files.push(file);
    total += file.size;
  }

  return { files, refused };
}
