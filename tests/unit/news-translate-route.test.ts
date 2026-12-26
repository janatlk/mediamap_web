import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/news/translate/route";
import { TRANSLATE_LIMITS } from "@/server/rate-limit";
import { savedTranslation, translateNewsItem } from "@/server/translate";

// Счёт переводов: модель бережём, готовое отдаём всем.

const caller = vi.hoisted(() => ({ address: "" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": caller.address }),
}));
vi.mock("@/server/translate", () => ({
  isTranslationLang: () => true,
  savedTranslation: vi.fn(),
  translateNewsItem: vi.fn(),
}));

const TEXT = { title: "Заголовок", snippet: null };

const ask = () =>
  POST(new Request("http://site/", { method: "POST", body: JSON.stringify({ id: 1, lang: "ru" }) }));

beforeEach(() => {
  vi.mocked(savedTranslation).mockReset().mockResolvedValue(null);
  vi.mocked(translateNewsItem).mockReset().mockResolvedValue(TEXT);
});

describe("POST /api/news/translate", () => {
  it("сверх порога модель не тревожит, другим адресам не мешает", async () => {
    caller.address = "203.0.113.1";
    for (let i = 0; i < TRANSLATE_LIMITS.burst; i += 1) expect((await ask()).status).toBe(200);

    const refused = await ask();
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ status: "error", error: "wait", seconds: 30 });
    expect(translateNewsItem).toHaveBeenCalledTimes(TRANSLATE_LIMITS.burst);

    // Готовый перевод отдаём и во время паузы.
    vi.mocked(savedTranslation).mockResolvedValue(TEXT);
    expect((await ask()).status).toBe(200);
    vi.mocked(savedTranslation).mockResolvedValue(null);

    caller.address = "203.0.113.2";
    expect((await ask()).status).toBe(200);
  });
});
