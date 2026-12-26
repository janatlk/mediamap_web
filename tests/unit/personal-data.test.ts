import { describe, expect, it } from "vitest";

import { findPersonalData } from "@/lib/personal-data";

const kinds = (text: string) => findPersonalData(text).map((found) => found.kind);

describe("findPersonalData", () => {
  it.each([
    "+996 555 12-34-56",
    "+996 (555) 123456",
    "996555123456",
    "0555 123 456",
    "0312 12 34 56",
    "555-123-456",
    "+7 999 123-45-67",
    "8 (999) 123-45-67",
    "пишите https://wa.me/996555123456",
  ])("телефон: %s", (text) => {
    expect(kinds(`Звоните ${text}, спросить Айгуль`)).toEqual(["phone"]);
  });

  it("почта — и это не @имя", () => {
    expect(findPersonalData("Мой адрес aigul.k@mail.kg.")).toEqual([
      { kind: "email", text: "aigul.k@mail.kg" },
    ]);
  });

  it("карта — и это не телефон", () => {
    expect(kinds("перевела на 4111 1111 1111 1111")).toEqual(["card"]);
    expect(kinds("карта 9417-0555-1234-5678")).toEqual(["card"]);
  });

  it("@имя", () => {
    expect(findPersonalData("в телеграме @aigul_k, ответьте")).toEqual([
      { kind: "handle", text: "@aigul_k" },
    ]);
  });

  it("находит всё сразу и не повторяется", () => {
    expect(kinds("0555123456, ещё раз 0555123456, a@b.kg, @aigul").sort()).toEqual([
      "email",
      "handle",
      "phone",
    ]);
  });

  it.each([
    "",
    "Пост от 05.12.2026 14:30 и 2026-12-05 10:20",
    "Просят 5000 сом, обещают 500 000 000",
    "Собрали 250 300 400 сом",
    "https://www.facebook.com/groups/123456789012345/posts/5551234567890",
    "https://www.tiktok.com/@someone/video/7301234567890123456",
  ])("не личное: %s", (text) => {
    expect(findPersonalData(text)).toEqual([]);
  });

  it("числа из соседних строк не склеивает", () => {
    expect(findPersonalData("Было 0555\n123 456 человек")).toEqual([]);
  });
});
