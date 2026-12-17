/*
  Язык поисковых запросов для сбора.

  ТЗ просит настройку «без программирования», поэтому синтаксис взят у
  поисковиков, к которому люди привыкли:

    слово            — слово целиком
    слово*           — слово с любым окончанием
    "точная фраза"   — фраза подряд
    #хештег          — хештег
    /выражение/      — регулярное выражение (для опытных)
    -слово  НЕ слово — исключить
    И  ИЛИ  AND OR   — связки; без связки между словами подразумевается И
    ( )              — группировка

  Флаг «с учётом словоформ» делает из каждого слова длиннее четырёх букв
  основу: «мошенничество» найдёт и «мошенничества», и «мошенничеству».
  Кыргызский склоняется ещё сильнее русского, и без этого флага поиск по
  нему почти бесполезен.

  Сравнение идёт по нормализованному тексту (normalize.ts): регистр,
  латиница внутри кириллицы и ң/ө/ү значения не имеют. Регулярное выражение
  — исключение: оно проверяется по исходному тексту, потому что человек,
  который его пишет, хочет точности.
*/

import { normalize } from "./normalize";

export type Node =
  | { kind: "word"; value: string; prefix: boolean }
  | { kind: "phrase"; value: string }
  | { kind: "tag"; value: string }
  | { kind: "regex"; value: RegExp }
  | { kind: "not"; node: Node }
  | { kind: "and"; nodes: Node[] }
  | { kind: "or"; nodes: Node[] };

export class QueryError extends Error {}

type Token =
  | { t: "term"; node: Node }
  | { t: "and" }
  | { t: "or" }
  | { t: "not" }
  | { t: "open" }
  | { t: "close" };

const AND = new Set(["and", "и"]);
const OR = new Set(["or", "или"]);
const NOT = new Set(["not", "не"]);

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ t: "open" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ t: "close" });
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "«") {
      const end = source.indexOf(ch === '"' ? '"' : "»", i + 1);
      if (end < 0) throw new QueryError("Не закрыта кавычка у фразы");
      const value = normalize(source.slice(i + 1, end));
      if (value) tokens.push({ t: "term", node: { kind: "phrase", value } });
      i = end + 1;
      continue;
    }
    if (ch === "/") {
      const end = source.indexOf("/", i + 1);
      if (end < 0) throw new QueryError("Не закрыто регулярное выражение: нужна вторая «/»");
      try {
        tokens.push({ t: "term", node: { kind: "regex", value: new RegExp(source.slice(i + 1, end), "iu") } });
      } catch {
        throw new QueryError(`Ошибка в регулярном выражении: ${source.slice(i + 1, end)}`);
      }
      i = end + 1;
      continue;
    }
    if (ch === "-" && i + 1 < source.length && !/\s/.test(source[i + 1])) {
      tokens.push({ t: "not" });
      i += 1;
      continue;
    }

    let j = i;
    while (j < source.length && !/[\s()"«]/.test(source[j])) j += 1;
    const raw = source.slice(i, j);
    i = j;

    const lower = raw.toLowerCase();
    if (AND.has(lower)) tokens.push({ t: "and" });
    else if (OR.has(lower)) tokens.push({ t: "or" });
    else if (NOT.has(lower)) tokens.push({ t: "not" });
    else if (raw.startsWith("#") && raw.length > 1) {
      tokens.push({ t: "term", node: { kind: "tag", value: normalize(raw.slice(1)) } });
    } else {
      const prefix = raw.endsWith("*");
      const value = normalize(prefix ? raw.slice(0, -1) : raw);
      if (value) tokens.push({ t: "term", node: { kind: "word", value, prefix } });
    }
  }

  return tokens;
}

/** Разбор запроса. Бросает QueryError с понятным текстом. */
export function parseQuery(source: string): Node {
  const tokens = tokenize(source);
  if (tokens.length === 0) throw new QueryError("Запрос пуст");
  let at = 0;

  const peek = () => tokens[at];

  // or := and (ИЛИ and)*
  function parseOr(): Node {
    const nodes = [parseAnd()];
    while (peek()?.t === "or") {
      at += 1;
      nodes.push(parseAnd());
    }
    return nodes.length === 1 ? nodes[0] : { kind: "or", nodes };
  }

  // and := unary ([И] unary)*
  function parseAnd(): Node {
    const nodes = [parseUnary()];
    for (;;) {
      const next = peek();
      if (!next || next.t === "or" || next.t === "close") break;
      if (next.t === "and") at += 1;
      nodes.push(parseUnary());
    }
    return nodes.length === 1 ? nodes[0] : { kind: "and", nodes };
  }

  function parseUnary(): Node {
    const next = peek();
    if (!next) throw new QueryError("Запрос оборван: после связки ничего нет");
    if (next.t === "not") {
      at += 1;
      return { kind: "not", node: parseUnary() };
    }
    if (next.t === "open") {
      at += 1;
      const inner = parseOr();
      if (peek()?.t !== "close") throw new QueryError("Не закрыта скобка");
      at += 1;
      return inner;
    }
    if (next.t === "term") {
      at += 1;
      return next.node;
    }
    throw new QueryError("Связка стоит не на месте: проверьте И / ИЛИ / скобки");
  }

  const tree = parseOr();
  if (at < tokens.length) throw new QueryError("Лишняя закрывающая скобка");
  return tree;
}

/** Основа слова для поиска со словоформами. */
export function stem(word: string): string {
  return word.length > 4 ? word.slice(0, -2) : word;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Начало слова: перед ним не буква и не цифра. Без этой границы «сми»
// находилось внутри «космической».
const wordStart = (body: string) => new RegExp(`(?<![\\p{L}\\p{N}])${body}`, "u");

type Prepared = { normalized: string; original: string };

function test(node: Node, text: Prepared, wordForms: boolean): boolean {
  switch (node.kind) {
    case "word": {
      const base = node.prefix || wordForms ? stem(node.value) : node.value;
      const tail = node.prefix || wordForms ? "\\p{L}*" : "(?![\\p{L}\\p{N}])";
      return wordStart(escape(base) + tail).test(text.normalized);
    }
    case "phrase":
      return wordStart(escape(node.value)).test(text.normalized);
    case "tag":
      return new RegExp(`#${escape(node.value)}(?![\\p{L}\\p{N}_])`, "u").test(text.normalized);
    case "regex":
      return node.value.test(text.original);
    case "not":
      return !test(node.node, text, wordForms);
    case "and":
      return node.nodes.every((child) => test(child, text, wordForms));
    case "or":
      return node.nodes.some((child) => test(child, text, wordForms));
  }
}

/** Подходит ли текст под запрос. */
export function matches(
  tree: Node,
  original: string,
  options: { wordForms?: boolean; normalized?: string } = {},
): boolean {
  const prepared = { original, normalized: options.normalized ?? normalize(original) };
  return test(tree, prepared, Boolean(options.wordForms));
}

/**
 * Слова для запроса к площадке.
 *
 * Площадки не понимают ни словоформ, ни регулярных выражений, поэтому им
 * уходят только положительные слова и фразы, а точный отбор делаем уже у
 * себя. Исключения площадке не отдаём: лишнее отсеем сами, а потерянное
 * из-за чужого «НЕ» не вернуть.
 */
export function positiveTerms(tree: Node): string[] {
  switch (tree.kind) {
    case "word":
      return [tree.value];
    case "phrase":
      return [`"${tree.value}"`];
    case "tag":
      return [`#${tree.value}`];
    case "regex":
    case "not":
      return [];
    case "and":
    case "or":
      return [...new Set(tree.nodes.flatMap(positiveTerms))];
  }
}
