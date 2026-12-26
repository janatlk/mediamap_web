import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", async () => ({
  redirect: (await import("./next-mocks")).redirectMock,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: vi.fn(),
}));

const viewer = vi.hoisted(() => ({ user: null as { id: number; role: string } | null }));
vi.mock("@/lib/auth", () => ({ currentUser: async () => viewer.user }));

import { db } from "@/lib/db";
import { findMaterials } from "@/server/assistant/materials";
import { loadCase, loadReceipt } from "@/server/case-data";
import { loadMapCases } from "@/server/map-data";
import { approveReport, rejectReport } from "@/server/moderation-actions";
import { loadReports } from "@/server/reports-data";
import { search } from "@/server/search-data";
import { makeReport, seedTypes, wipe } from "./db-helpers";
import { redirectOf } from "./next-mocks";

// Рассказ заявителя правят перед публикацией: наружу — правленый, исходный
// остаётся сотрудникам и самому заявителю.

const ORIGINAL = "Меня зовут Айжаркын, телефон 0555 123 456. Соседа травят в чате.";
const EDITED = "Соседа травят в домовом чате.";

type Report = Awaited<ReturnType<typeof makeReport>>;

const decision = (report: Report, fields: Record<string, string> = {}) => {
  const data = new FormData();
  for (const [key, value] of Object.entries({ id: String(report.id), headline: "Травля", note: "", ...fields })) {
    data.set(key, value);
  }
  return data;
};

/** Что шлёт форма: чем поле было заполнено и что в нём стало. */
const edit = (report: Report, now: string, was = ORIGINAL, more: Record<string, string> = {}) =>
  redirectOf(approveReport(decision(report, { publicCommentWas: was, publicComment: now, ...more })));

const stored = async (report: Report) =>
  (await db.report.findUniqueOrThrow({ where: { id: report.id } })).publicComment;

const caseHits = async (query: string) =>
  (await search(query, "ru")).groups.find((group) => group.id === "cases")?.hits.length ?? 0;

let report: Report;

beforeEach(async () => {
  await wipe();
  await seedTypes();
  const staff = await db.user.create({ data: { email: "mod@example.kg", role: "MODERATOR" } });
  viewer.user = { id: staff.id, role: "MODERATOR" };
  report = await makeReport({ authorComment: ORIGINAL, receiptToken: "mine" });
  await db.report.update({ where: { id: report.id }, data: { regionCode: "naryn" } });
});

describe("публичный вариант рассказа", () => {
  it("посторонние видят правленый текст, исходный не меняется", async () => {
    await edit(report, EDITED);

    expect((await loadCase(report.publicId))?.comment).toBe(EDITED);
    expect((await loadMapCases("ru")).cases[0].text).toBe(EDITED);
    expect(JSON.stringify([await loadCase(report.publicId), await loadMapCases("ru")])).not.toContain("0555");

    const row = await db.report.findUniqueOrThrow({ where: { id: report.id } });
    expect(row).toMatchObject({ authorComment: ORIGINAL, publicComment: EDITED, status: "APPROVED" });
    expect((await loadReceipt("mine"))?.story).toBe(ORIGINAL);
    const { rows } = await loadReports({ status: "ALL", query: "", page: 1 });
    expect(rows[0]).toMatchObject({ story: ORIGINAL, publicStory: EDITED });
  });

  it("пустое поле прячет рассказ, а не возвращает исходный", async () => {
    await edit(report, "  ");
    expect(await stored(report)).toBe("");
    expect((await loadCase(report.publicId))?.comment).toBeNull();
    expect((await loadMapCases("ru")).cases[0].text).toBeNull();
    expect(await caseHits("Айжаркын")).toBe(0);
  });

  it("поиск и помощник не находят по скрытому тексту", async () => {
    await edit(report, EDITED);
    expect(await caseHits("Айжаркын")).toBe(0);
    expect(await caseHits("0555 123")).toBe(0);
    expect(await caseHits("домовом")).toBe(1);
    expect((await findMaterials("Кто такая Айжаркын?", "ru")).cases).toEqual([]);
    expect((await findMaterials("Что в домовом чате?", "ru")).cases).toHaveLength(1);
  });

  it("приметы с вырезанным текстом наружу не уходят", async () => {
    await db.report.update({
      where: { id: report.id },
      data: {
        aiVerdict: "hate-speech",
        aiConfidence: 0.9,
        aiSource: "model",
        aiMarkers: JSON.stringify(["телефон 0555 123 456", "Соседа травят"]),
      },
    });
    await edit(report, EDITED);
    expect((await loadCase(report.publicId))?.ai?.markers).toEqual(["Соседа травят"]);
  });

  it("не правили — остаётся исходный, и в базе null", async () => {
    // Браузер меняет переносы строк, правкой это не считается.
    await edit(report, `${ORIGINAL}\r\n`);
    expect(await stored(report)).toBeNull();
    expect((await loadCase(report.publicId))?.comment).toBe(ORIGINAL);
  });

  it("правится и после публикации; вернули исходный — снова null", async () => {
    await edit(report, ORIGINAL);
    await edit(report, EDITED);
    expect(await stored(report)).toBe(EDITED);
    await edit(report, "", EDITED);
    expect(await stored(report)).toBe("");
    await edit(report, ORIGINAL, "");
    expect(await stored(report)).toBeNull();
  });

  it("старая вкладка и форма без поля чужую правку не затирают", async () => {
    await edit(report, EDITED);
    await edit(report, ORIGINAL, ORIGINAL, { headline: "Новый заголовок" });
    expect(await stored(report)).toBe(EDITED);
    await redirectOf(rejectReport(decision(report)));
    expect(await stored(report)).toBe(EDITED);
  });

  it.each([
    ["гость", null],
    ["заявитель", { id: 1, role: "REPORTER" }],
  ])("%s править не может", async (_name, user) => {
    viewer.user = user;
    expect(await edit(report, EDITED)).toBe("/admin/login");
    expect(await db.report.findUniqueOrThrow({ where: { id: report.id } })).toMatchObject({
      publicComment: null,
      status: "PENDING",
    });
  });
});
