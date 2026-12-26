import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Хранилище — во временной папке: настоящее лежит в uploads/ проекта.
const store = vi.hoisted(() => ({ dir: "", next: 0 }));
vi.mock("@/server/storage", async () => {
  const fs = await import("node:fs");
  const { join } = await import("node:path");
  const filePath = (key: string) => join(store.dir, key);
  return {
    filePath,
    read: (key: string) => fs.createReadStream(filePath(key)),
    put: async (data: Buffer, ext: string) => {
      const key = `copy-${++store.next}.${ext}`;
      await fs.promises.writeFile(filePath(key), data);
      return key;
    },
    remove: (key: string) => fs.promises.rm(filePath(key), { force: true }),
  };
});

const viewer = vi.hoisted(() => ({ role: null as string | null }));
vi.mock("@/lib/auth", () => ({
  currentUser: async () => (viewer.role ? { role: viewer.role } : null),
}));
vi.mock("@/server/ml-service", () => ({ mlServiceUrl: () => "http://ml.test" }));

// Вместо python: отвечаем размерами того файла, который дали на разбор.
vi.mock("node:child_process", async (original) => {
  const spawn = (_command: string, [, file]: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill: () => {} });
    void sharp(file)
      .metadata()
      .then(({ width, height }) => {
        child.stdout.emit("data", JSON.stringify({ width, height, lines: [], faces: [], missing: [] }));
        child.emit("close", 0);
      });
    return child;
  };
  return { ...(await original<typeof import("node:child_process")>()), spawn };
});

import { GET } from "@/app/api/attachments/[id]/route";
import { db } from "@/lib/db";
import { applyBoxes, redactAttachment, regenerateCopy, render, type Box } from "@/server/redact";
import { makeReport, seedTypes, wipe } from "./db-helpers";

const BOTTOM: Box = [20, 240, 60, 40];

/*
  Фото с телефона: в файле лежит набок (300×200, orientation 6), на экране
  стоит (200×300). Сверху белое, внизу мелкая чёрно-белая «клетка» — после
  размытия она становится серой, и это видно по разбросу яркости.
*/
async function phonePhoto(): Promise<Buffer> {
  const raw = Buffer.alloc(200 * 300, 255);
  for (let y = 200; y < 300; y += 1)
    for (let x = 0; x < 200; x += 1) raw[y * 200 + x] = ((x >> 1) + (y >> 1)) % 2 ? 255 : 0;
  const onScreen = await sharp(raw, { raw: { width: 200, height: 300, channels: 1 } }).png().toBuffer();
  return sharp(onScreen)
    .rotate(270)
    .jpeg({ quality: 100 })
    .withExif({ IFD0: { Make: "SecretPhone" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "42/1 52/1 0/1" } })
    .withMetadata({ orientation: 6 })
    .toBuffer();
}

const contrast = async (image: Buffer, [left, top, width, height]: Box) => {
  const cut = await sharp(image).extract({ left, top, width, height }).greyscale().toBuffer();
  return (await sharp(cut).stats()).channels[0].stdev;
};

const row = (id: string) => db.attachment.findUniqueOrThrow({ where: { id } });
const get = (id: string, query = "") =>
  GET(new NextRequest(`http://localhost/api/attachments/${id}${query}`), { params: Promise.resolve({ id }) });
const files = async () => (await readdir(store.dir)).filter((name) => name.startsWith("copy-"));

let photo: Buffer;

async function attach(fields: Record<string, unknown> = {}) {
  const report = await makeReport({ status: "APPROVED", receiptToken: "mine" });
  return db.attachment.create({
    data: {
      reportId: report.id,
      kind: "IMAGE",
      mime: "image/jpeg",
      size: photo.length,
      name: "photo.jpg",
      key: "photo.jpg",
      public: true,
      ...fields,
    },
  });
}

beforeAll(async () => {
  photo = await phonePhoto();
});

beforeEach(async () => {
  await wipe();
  await seedTypes();
  viewer.role = null;
  if (store.dir) await rm(store.dir, { recursive: true, force: true });
  store.dir = await mkdtemp(path.join(tmpdir(), "redact-test-"));
  await writeFile(path.join(store.dir, "photo.jpg"), photo);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await rm(store.dir, { recursive: true, force: true });
});

describe("размытая копия", () => {
  it("у фото с EXIF-поворотом закрывает рамку внизу и не трогает остальное", async () => {
    expect((await sharp(photo).metadata()).orientation).toBe(6);

    const copy = await render(path.join(store.dir, "photo.jpg"), [BOTTOM]);
    const meta = await sharp(copy).metadata();
    expect([meta.width, meta.height]).toEqual([200, 300]);
    expect(await contrast(copy, [30, 250, 40, 20])).toBeLessThan(40);
    expect(await contrast(copy, [120, 250, 40, 20])).toBeGreaterThan(90);
  });

  it("рамки за краем и дробные не роняют отрисовку", async () => {
    const copy = await render(path.join(store.dir, "photo.jpg"), [
      [-10.5, 250.2, 60.7, 500],
      [900, 900, 10, 10],
    ]);
    expect(await contrast(copy, [5, 260, 35, 35])).toBeLessThan(40);
  });
});

describe("что получает посетитель", () => {
  it("пустой список — всё равно копия без EXIF", async () => {
    const { id } = await attach();
    await applyBoxes(id, [], "manual");

    const response = await get(id);
    expect(response.status).toBe(200);
    const body = Buffer.from(await response.arrayBuffer());
    const meta = await sharp(body).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    expect(body.includes("SecretPhone")).toBe(false);
    expect(photo.includes("SecretPhone")).toBe(true);
  });

  it("старой строке с «[]» копия делается при первом обращении, один раз", async () => {
    const { id } = await attach({ redactBoxes: "[]", redactBy: "auto" });
    const answers = await Promise.all([get(id), get(id), get(id)]);
    for (const answer of answers) {
      expect(answer.status).toBe(200);
      expect((await sharp(Buffer.from(await answer.arrayBuffer())).metadata()).exif).toBeUndefined();
    }
    expect(await files()).toHaveLength(1);
    expect(await row(id)).toMatchObject({ redactBoxes: "[]", redactBy: "auto" });
  });

  it("не разобран, испорчен список или сам файл — 404, а не оригинал", async () => {
    const fresh = await attach();
    expect((await get(fresh.id)).status).toBe(404);

    await db.attachment.update({ where: { id: fresh.id }, data: { redactBoxes: "[[1,2,3]]" } });
    expect((await get(fresh.id)).status).toBe(404);

    const silent = vi.spyOn(console, "error").mockImplementation(() => {});
    await writeFile(path.join(store.dir, "photo.jpg"), "не картинка");
    await db.attachment.update({ where: { id: fresh.id }, data: { redactBoxes: "[]" } });
    expect((await get(fresh.id)).status).toBe(404);
    silent.mockRestore();
  });

  it("сотрудник и заявитель видят оригинал, а в предпросмотре — копию", async () => {
    const { id } = await attach({ redactBoxes: "[]" });
    const body = async (query: string) => Buffer.from(await (await get(id, query)).arrayBuffer());
    expect((await body("?t=mine")).equals(photo)).toBe(true);
    viewer.role = "ADMIN";
    expect((await body("")).equals(photo)).toBe(true);
    expect((await sharp(await body("?v=public")).metadata()).exif).toBeUndefined();
  });
});

describe("автоматика и ручная правка", () => {
  /** Ответ модели; before — что успело случиться, пока она думала. */
  const model = (before: () => Promise<unknown>) => {
    const sent: { width: number; height: number; image_base64: string }[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      await before();
      return Response.json({ lines: [], faces: [], extra: [{ text: "имя", box: [100, 100, 20, 20] }] });
    });
    return sent;
  };

  it.each([false, true])("правка, сохранённая во время разбора, остаётся (force: %s)", async (force) => {
    const { id } = await attach();
    model(() => applyBoxes(id, [BOTTOM], "manual"));

    expect(await redactAttachment(id, { force })).toBe("skipped");
    const saved = await row(id);
    expect(saved).toMatchObject({ redactBoxes: JSON.stringify([BOTTOM]), redactBy: "manual" });
    // Файл проигравшей автоматики убран.
    expect(await files()).toEqual([saved.redactKey]);
  });

  it("force затирает прежнюю правку, и модель видит снимок уже повёрнутым", async () => {
    const { id } = await attach();
    await applyBoxes(id, [BOTTOM], "manual");
    const sent = model(async () => {});

    expect(await redactAttachment(id)).toBe("skipped");
    expect(await redactAttachment(id, { force: true })).toBe("done");
    const saved = await row(id);
    expect(saved.redactBy).toBe("auto");
    expect(await files()).toEqual([saved.redactKey]);

    expect(sent).toHaveLength(1);
    const meta = await sharp(Buffer.from(sent[0].image_base64, "base64")).metadata();
    expect([meta.width, meta.height]).toEqual([200, 300]);
    expect([sent[0].width, sent[0].height]).toEqual([200, 300]);
  });
});

describe("перерисовка копий", () => {
  it("без apply не пишет, с apply меняет файл, повтор ничего не меняет", async () => {
    await writeFile(path.join(store.dir, "copy-old.jpg"), "старая копия");
    const before = await attach({
      redactBoxes: JSON.stringify([BOTTOM]),
      redactKey: "copy-old.jpg",
      redactBy: "manual",
      redactedAt: new Date("2026-12-01T10:00:00Z"),
    });

    expect(await regenerateCopy(before.id)).toBe("changed");
    expect(await row(before.id)).toEqual(before);
    expect(await files()).toEqual(["copy-old.jpg"]);

    expect(await regenerateCopy(before.id, { apply: true })).toBe("changed");
    const after = await row(before.id);
    expect(after).toEqual({ ...before, redactKey: after.redactKey });
    expect(existsSync(path.join(store.dir, "copy-old.jpg"))).toBe(false);
    const copy = await readFile(path.join(store.dir, after.redactKey!));
    expect(await contrast(copy, [30, 250, 40, 20])).toBeLessThan(40);

    expect(await regenerateCopy(before.id, { apply: true })).toBe("same");
    expect(await files()).toEqual([after.redactKey]);
  });
});
