/*
  Похожее на личные данные в тексте: телефоны, почта, номера карт, @имена.

  Только подсказка проверяющему, сами ничего не вырезаем: номер в рассказе
  бывает и номером мошенника, и решать, чей он, должен человек. Поэтому
  лишнее срабатывание здесь дешевле пропуска. Имена и адреса так не найти —
  их видит только тот, кто читает.
*/

export type PersonalKind = "phone" | "email" | "card" | "handle";

export type PersonalMatch = { kind: PersonalKind; text: string };

// Между цифрами номера: пробелы, скобки, точки, тире. Не перенос строки —
// иначе склеились бы числа из соседних строк.
const GAP = "[ \\t\\u00a0().\\-–]{0,3}";
const digits = (count: string) => `(?:${GAP}\\d){${count}}`;

const EMAIL = /[\p{L}\d._%+-]+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/giu;
const URL_LIKE = /(?:https?:\/\/|www\.|wa\.me\/|api\.whatsapp\.com\/)\S+/giu;
const WHATSAPP = /(?:wa\.me\/|[?&]phone=)(?:\+|%2B)?\d{9,15}/i;
const DATE = /(?<!\d)(?:(?:19|20)\d{2}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-](?:19|20)\d{2})(?!\d)/g;
const CARD = /(?<!\d)\d(?:[ \u00a0-]?\d){12,18}(?!\d)/g;
const HANDLE = /(?<![\p{L}\d._/@])@[a-z\d_](?:[a-z\d_.]*[a-z\d_])?/giu;

const PHONE = new RegExp(
  [
    // +996 555 12-34-56, +7 (999) …, любой другой код страны.
    `\\+${GAP}\\d${digits("8,14")}`,
    // 996 555 123 456 и 00996…
    `(?<!\\d)(?:00)?996${digits("9")}`,
    // 0555 123 456, 0312 12-34-56.
    `(?<!\\d)0${digits("9")}`,
    // 8 999 123-45-67.
    `(?<!\\d)[78]${digits("10")}`,
    // 555 123 456 — без нуля в начале, как часто и пишут.
    `(?<!\\d)[2579]${digits("8")}`,
  ]
    .map((form) => `(?:${form})(?!\\d)`)
    .join("|"),
  "g",
);

/** Контрольная сумма карты: отличает номер карты от длинного числа. */
function luhn(number: string): boolean {
  let sum = 0;
  for (let at = 0; at < number.length; at += 1) {
    let digit = Number(number[number.length - 1 - at]);
    if (at % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

// Шестнадцать цифр — карта и без суммы: в ней бывает опечатка, а номер от
// этого личным быть не перестаёт.
const isCard = (found: string) => {
  const number = found.replace(/\D/g, "");
  return number.length === 16 || luhn(number);
};

/** Девять цифр без кода — телефон или сумма: «500 000 000 сом» не телефон. */
const isPhone = (found: string, rest: string) =>
  found.replace(/\D/g, "").length !== 9 ||
  (!/000$/.test(found) && !/^\s*(?:сом|руб|тенге|долл|евро|млн|[$₽€])/i.test(rest));

/** Всё похожее на личные данные, без повторов. */
export function findPersonalData(text: string | null | undefined): PersonalMatch[] {
  if (!text) return [];

  const found = new Map<string, PersonalMatch>();
  let left = text;

  // Найденное вырезаем: в почте есть «@», а в карте — готовый телефон.
  const take = (
    kind: PersonalKind | null,
    pattern: RegExp,
    ok: (match: string, rest: string) => boolean = () => true,
  ) => {
    left = left.replace(pattern, (match: string, ...args: unknown[]) => {
      const at = args.find((arg): arg is number => typeof arg === "number") ?? 0;
      const whole = args.findLast((arg): arg is string => typeof arg === "string") ?? "";
      if (!ok(match, whole.slice(at + match.length))) return match;
      if (kind) found.set(`${kind}:${match}`, { kind, text: match.trim() });
      return "\n";
    });
  };

  take("email", EMAIL);
  // Ссылки — после почты и до цифр: в адресе поста полно длинных чисел, и
  // телефон там бывает только у WhatsApp.
  take("phone", URL_LIKE, (match) => WHATSAPP.test(match));
  take(null, URL_LIKE);
  take(null, DATE);
  take("card", CARD, isCard);
  take("phone", PHONE, isPhone);
  take("handle", HANDLE);

  return [...found.values()];
}
