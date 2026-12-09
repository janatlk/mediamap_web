import { describe, expect, it } from "vitest";

import { base32Decode, base32Encode, codeAt, currentStep, verifyTotp } from "@/lib/totp";

// Тестовый секрет из RFC 6238 (ASCII "12345678901234567890").
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("TOTP", () => {
  it("совпадает с примерами RFC 6238 (SHA-1, последние 6 цифр)", () => {
    // Время 59 с → шаг 1 → 94287082; 1111111109 → 07081804; 1234567890 → 89005924.
    expect(codeAt(RFC_SECRET, Math.floor(59 / 30))).toBe("287082");
    expect(codeAt(RFC_SECRET, Math.floor(1111111109 / 30))).toBe("081804");
    expect(codeAt(RFC_SECRET, Math.floor(1234567890 / 30))).toBe("005924");
  });

  it("base32 туда и обратно", () => {
    const bytes = Buffer.from([0, 1, 2, 250, 255, 7, 8]);
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
  });

  it("принимает текущий и соседний шаг, отвергает старый и повтор", () => {
    const now = 1_800_000_000_000;
    const step = currentStep(now);
    expect(verifyTotp(RFC_SECRET, codeAt(RFC_SECRET, step), null, now)).toBe(step);
    expect(verifyTotp(RFC_SECRET, codeAt(RFC_SECRET, step - 1), null, now)).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, codeAt(RFC_SECRET, step - 3), null, now)).toBeNull();
    // Тот же код второй раз не проходит.
    expect(verifyTotp(RFC_SECRET, codeAt(RFC_SECRET, step), step, now)).toBeNull();
    expect(verifyTotp(RFC_SECRET, "12345", null, now)).toBeNull();
  });
});
