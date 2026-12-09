import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/*
  Коды из приложения на телефоне (Google Authenticator, Яндекс Ключ,
  Microsoft Authenticator, Bitwarden) — стандарт TOTP, RFC 6238.

  Сделано своими силами, а не библиотекой: это тридцать строк вокруг
  HMAC, и проще их прочитать, чем проверять чужой пакет. Параметры —
  те, что понимают все приложения: SHA-1, 6 цифр, шаг 30 секунд.
*/

const STEP_SECONDS = 30;
const DIGITS = 6;
/** Часы телефона могут отставать: принимаем соседний шаг в обе стороны. */
const DRIFT_STEPS = 1;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Новый секрет: 20 случайных байт, как советует RFC 4226. */
export const newTotpSecret = (): string => base32Encode(randomBytes(20));

/** Код для заданного 30-секундного шага. */
export function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 15;
  const number = (hmac.readUInt32BE(offset) & 0x7fffffff) % 10 ** DIGITS;
  return String(number).padStart(DIGITS, "0");
}

export const currentStep = (now = Date.now()): number =>
  Math.floor(now / 1000 / STEP_SECONDS);

/**
 * Проверяет код. Возвращает номер шага, которому он подошёл, или null.
 *
 * Шаг нужен, чтобы запомнить его и не принять тот же код второй раз:
 * подсмотренный через плечо код иначе работал бы ещё полторы минуты.
 */
export function verifyTotp(
  secret: string,
  code: string,
  lastStep: number | null,
  now = Date.now(),
): number | null {
  const given = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(given)) return null;

  const step = currentStep(now);
  for (let drift = -DRIFT_STEPS; drift <= DRIFT_STEPS; drift++) {
    const candidate = step + drift;
    if (lastStep !== null && candidate <= lastStep) continue;
    const expected = Buffer.from(codeAt(secret, candidate));
    if (timingSafeEqual(expected, Buffer.from(given))) return candidate;
  }
  return null;
}

/** Ссылка, которую приложение понимает из QR-кода. */
export function otpauthUri(secret: string, account: string): string {
  const issuer = "MediaMap";
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}
