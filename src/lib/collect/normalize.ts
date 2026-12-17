/*
  Нормализация текста для поиска.

  Исходный текст не трогаем никогда: он хранится как есть, с эмодзи и
  ошибками, и в выгрузку идёт он. Нормализованный — служебная копия рядом,
  по которой ищут.

  Что делает копия:
    * убирает невидимые символы и лишние пробелы;
    * приводит к нижнему регистру, ё к е;
    * латинские буквы внутри кириллического слова меняет на кириллицу:
      «СP0ЧН0» в рассылках пишут латиницей и нулями, чтобы обойти фильтры;
    * сводит кыргызские ң, ө, ү к н, о, у — в комментариях их пишут и так,
      и так, и поиск должен находить оба написания.

  Последнее — только для поиска: определитель языка смотрит на исходный
  текст, где ң, ө, ү как раз главная примета кыргызского.
*/

// Латиница, которая выглядит как кириллица.
const LOOKALIKE: Record<string, string> = {
  a: "а", b: "в", c: "с", e: "е", h: "н", k: "к", m: "м", o: "о",
  p: "р", t: "т", x: "х", y: "у", "0": "о", "3": "з",
};

const KYRGYZ_FOLD: Record<string, string> = { "ң": "н", "ө": "о", "ү": "у" };

const INVISIBLE = /[​-‏⁠﻿­]/g;
const CYRILLIC = /[Ѐ-ӿ]/;

/** Слово, в котором есть кириллица, чистим от латинских двойников. */
function fixMixedWord(word: string): string {
  if (!CYRILLIC.test(word)) return word;
  let out = "";
  for (const ch of word) out += LOOKALIKE[ch] ?? ch;
  return out;
}

/** Копия для поиска. Пустая строка — нормальный ответ на пустой текст. */
export function normalize(text: string): string {
  const lowered = text
    .normalize("NFC")
    .replace(INVISIBLE, "")
    .toLowerCase()
    .replace(/ё/g, "е");

  const words = lowered.split(/(\s+)/).map((part) => (/\s/.test(part) ? part : fixMixedWord(part)));

  let folded = "";
  for (const ch of words.join("")) folded += KYRGYZ_FOLD[ch] ?? ch;

  return folded.replace(/\s+/g, " ").trim();
}

/** Чистка исходного текста для показа: только пробелы и невидимые символы. */
export function tidy(text: string): string {
  return text.replace(INVISIBLE, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}
