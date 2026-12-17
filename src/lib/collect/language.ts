/*
  Определение языка: русский, кыргызский, смешанный, неизвестный.

  Готовые определители языка кыргызский знают плохо и на коротких
  комментариях часто называют его русским: алфавит один. Поэтому считаем
  сами, по двум приметам:

    * буквы ң, ө, ү — в русском их нет вовсе;
    * частые служебные слова каждого языка.

  Уверенность — это перевес одного языка над другим, а не вероятность в
  строгом смысле. Её назначение — показать эксперту, где стоит проверить
  глазами: короткий текст из трёх слов честно получает низкую уверенность.
*/

export type Language = "ru" | "ky" | "mixed" | "unknown";

const KY_WORDS = new Set([
  "жана", "менен", "үчүн", "учун", "деп", "эле", "бул", "керек", "болот", "эмес",
  "экен", "жок", "бар", "кандай", "биз", "силер", "алар", "мен", "сен", "ал",
  "дагы", "болсо", "болуп", "кылып", "анан", "ушул", "ошол", "эмне", "кийин",
  "абдан", "өтө", "ото", "гана", "чейин", "боюнча", "тууралуу", "жакшы", "жаман",
]);

const RU_WORDS = new Set([
  "и", "в", "не", "на", "что", "это", "как", "по", "но", "для", "его", "все",
  "так", "же", "уже", "от", "из", "за", "только", "они", "мы", "вы", "был",
  "была", "будет", "если", "или", "когда", "очень", "просто", "нет", "да",
  "надо", "можно", "который", "которые", "чтобы", "этот", "эти", "там", "тут",
]);

const KY_LETTERS = /[ңөүҢӨҮ]/g;

export type Detected = { language: Language; confidence: number };

export function detectLanguage(text: string): Detected {
  const words = text.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  const cyrillic = words.filter((word) => /[Ѐ-ӿ]/.test(word));
  if (cyrillic.length === 0) return { language: "unknown", confidence: 0 };

  const kyLetters = (text.match(KY_LETTERS) ?? []).length;
  let ky = kyLetters * 1.5;
  let ru = 0;

  for (const word of cyrillic) {
    if (KY_WORDS.has(word)) ky += 1;
    if (RU_WORDS.has(word)) ru += 1;
  }

  const total = ky + ru;
  // Ни одной приметы: короткий текст из имён и сокращений.
  if (total < 1) return { language: "unknown", confidence: 0.2 };

  const kyShare = ky / total;
  // Чем больше примет, тем больше доверия ответу: три слова — не повод
  // для уверенности, даже если все три кыргызские.
  const support = Math.min(1, total / 6);

  if (kyShare > 0.25 && kyShare < 0.75 && ky >= 1.5 && ru >= 1.5) {
    return { language: "mixed", confidence: round(support * (1 - Math.abs(kyShare - 0.5))) };
  }

  const language: Language = kyShare >= 0.5 ? "ky" : "ru";
  const margin = Math.abs(kyShare - 0.5) * 2;
  return { language, confidence: round(0.3 + 0.7 * margin * support) };
}

const round = (value: number) => Math.round(value * 100) / 100;

export const LANGUAGE_NAME: Record<Language, string> = {
  ru: "русский",
  ky: "кыргызский",
  mixed: "смешанный",
  unknown: "неизвестно",
};
