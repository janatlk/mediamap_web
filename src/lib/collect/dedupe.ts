/*
  Повторы при сборе.

  Два уровня, как в ТЗ:

  1. Точный повтор — по отпечатку текста: регистр, знаки и числа не
     считаются. Рассылка «переведите 5000 сом» и «переведите 30 000 сом» —
     один текст: у рассылок меняются именно суммы и номера.

  2. Почти одинаковый текст — по simhash: короткому «слепку» текста, у
     которого похожие тексты отличаются в немногих битах. Перепечатка с
     другим заголовком или добавленной подписью ловится здесь.

  Повтор не удаляется. Он ссылается на основную запись (duplicate_of) и не
  идёт в выгрузку, но ссылка на оригинал и источник у него остаются — так
  видно, сколько раз и где текст разошёлся, а это само по себе сведение.
*/

import { createHash } from "node:crypto";

import { normalize } from "./normalize";

/** Отпечаток для точных повторов. */
export function fingerprint(text: string): string {
  const masked = normalize(text)
    .replace(/\d(?:[\d\s]*\d)?/g, "#")
    .replace(/[^\p{L}\p{N}#]+/gu, " ")
    .trim();
  return masked ? createHash("sha1").update(masked).digest("hex") : "";
}

// 64-битный FNV-1a: быстрый и без зависимостей. Криптостойкость здесь не нужна.
// Числа через BigInt(), а не литералами вида 1n: проект собирается под ES2017.
const ZERO = BigInt(0);
const ONE = BigInt(1);
const FNV_OFFSET = BigInt("0xcbf29ce484222325");
const FNV_PRIME = BigInt("0x100000001b3");
const MASK64 = BigInt("0xffffffffffffffff");
function fnv64(text: string): bigint {
  let hash = FNV_OFFSET;
  for (const byte of Buffer.from(text)) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & MASK64;
  }
  return hash;
}

/**
 * Слепок текста. Строка из 16 шестнадцатеричных знаков.
 *
 * Строится по тройкам слов, а не по словам: по отдельным словам похожими
 * выходят любые два текста на одну тему, а нам нужны перепечатки.
 */
export function simhash(text: string): string {
  const words = normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length === 0) return "";

  const shingles =
    words.length < 3 ? [words.join(" ")] : words.slice(0, -2).map((_, i) => words.slice(i, i + 3).join(" "));

  const weights = new Array<number>(64).fill(0);
  for (const shingle of shingles) {
    const hash = fnv64(shingle);
    for (let bit = 0; bit < 64; bit += 1) {
      weights[bit] += (hash >> BigInt(bit)) & ONE ? 1 : -1;
    }
  }

  let out = ZERO;
  for (let bit = 0; bit < 64; bit += 1) if (weights[bit] > 0) out |= ONE << BigInt(bit);
  return out.toString(16).padStart(16, "0");
}

/** Сколько битов различается у двух слепков. */
export function distance(a: string, b: string): number {
  if (!a || !b) return 64;
  let diff = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (diff) {
    count += Number(diff & ONE);
    diff >>= ONE;
  }
  return count;
}

/*
  Почти одинаковые тексты: решает доля общих троек слов (мера Жаккара).

  Слепок simhash для коротких текстов шумный: на новостной заметке в два
  десятка слов одна добавленная фраза сдвигает его на 8 битов из 64, а
  совсем другая заметка того же склада — на 20. Порог по слепку тут либо
  пропускает перепечатки, либо склеивает разное. Поэтому слепок служит
  только грубым отбором кандидатов (CANDIDATE_BITS), а решение принимает
  прямое сравнение текстов.
*/

/** Сколько битов слепка допускаем у кандидата в почти-дубли. */
export const CANDIDATE_BITS = 18;

/** Доля общих троек слов, начиная с которой тексты считаем одним. */
export const NEAR_SHARE = 0.7;

function shingles(text: string): Set<string> {
  const words = normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length < 3) return new Set(words.length ? [words.join(" ")] : []);
  return new Set(words.slice(0, -2).map((_, i) => words.slice(i, i + 3).join(" ")));
}

/** Доля общих троек слов: 1 — одинаковые тексты, 0 — ничего общего. */
export function similarity(a: string, b: string): number {
  const left = shingles(a);
  const right = shingles(b);
  if (left.size === 0 || right.size === 0) return 0;
  let common = 0;
  for (const item of left) if (right.has(item)) common += 1;
  return common / (left.size + right.size - common);
}

/** Почти одинаковые ли тексты. Слепки — для быстрого отказа. */
export function nearDuplicate(
  a: { text: string; simhash: string },
  b: { text: string; simhash: string },
): boolean {
  if (distance(a.simhash, b.simhash) > CANDIDATE_BITS) return false;
  return similarity(a.text, b.text) >= NEAR_SHARE;
}
