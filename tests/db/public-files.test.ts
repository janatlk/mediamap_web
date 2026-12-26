import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Хранилище — во временной папке: настоящее лежит в uploads/ проекта.
const store = vi.hoisted(() => ({ dir: "", next: 0 }));
vi.mock("@/server/storage", async () => {
  const fs = await import("node:fs");
  const { join } = await import("node:path");
  const filePath = (key: string) => join(store.dir, key);
  const moveTo = (temp: string, key: string) => fs.promises.rename(temp, filePath(key));
  return {
    filePath,
    moveTo,
    tempFile: (id: string) => filePath(`${id}.part`),
    ensureTempDir: async () => {},
    adopt: async (temp: string, ext: string) => {
      const key = `copy-${++store.next}.${ext}`;
      await moveTo(temp, key);
      return key;
    },
    sizeOf: (key: string) => fs.promises.stat(filePath(key)).then((s) => s.size, () => null),
    remove: (key: string) => fs.promises.rm(filePath(key), { force: true }),
  };
});

const viewer = vi.hoisted(() => ({ role: null as string | null }));
vi.mock("@/lib/auth", () => ({
  currentUser: async () => (viewer.role ? { role: viewer.role } : null),
}));

/*
  Вместо ffmpeg: вырезает из файла слово «GPS» и пишет результат туда, куда
  велено. fail решает, на каком запуске он падает.
*/
const ffmpeg = vi.hoisted(() => ({ runs: [] as string[][], fail: (_args: string[]): boolean => false }));
vi.mock("node:child_process", async (original) => {
  const { promises: fs } = await import("node:fs");
  const spawn = (_command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { kill: () => {} });
    ffmpeg.runs.push(args);
    void (async () => {
      const target = args.at(-1)!;
      const bad = ffmpeg.fail(args);
      const data = await fs.readFile(args[args.indexOf("-i") + 1], "utf8");
      // Упавший ffmpeg оставляет за собой огрызок — его тоже надо убрать.
      await fs.writeFile(target, bad ? "огрызок" : data.replace("GPS", ""));
      child.emit("close", bad ? 1 : 0);
    })();
    return child;
  };
  return { ...(await original<typeof import("node:child_process")>()), spawn };
});

import { GET as getAttachment } from "@/app/api/attachments/[id]/route";
import { GET as getFund } from "@/app/api/fund/files/[id]/route";
import { db } from "@/lib/db";
import { deleteProjectFile } from "@/server/fund";
import { makeReport, seedTypes, wipe } from "./db-helpers";

const VIDEO = "GPSvideo-stream";
const CLEAN = "video-stream";

const call =
  (handler: typeof getAttachment, base: string) =>
  (id: string, query = "", headers: Record<string, string> = {}) =>
    handler(new NextRequest(`http://localhost/api/${base}/${id}${query}`, { headers }), {
      params: Promise.resolve({ id }),
    });
const attachment = call(getAttachment, "attachments");
const fund = call(getFund, "fund/files");
const listing = async () => (await readdir(store.dir)).sort();

async function attach(fields: Record<string, unknown> = {}) {
  const report = await makeReport({ status: "APPROVED", receiptToken: "mine" });
  const file = await db.attachment.create({
    data: {
      reportId: report.id,
      kind: "VIDEO",
      mime: "video/mp4",
      size: VIDEO.length,
      name: "video.mp4",
      key: "video.mp4",
      public: true,
      ...fields,
    },
  });
  await writeFile(path.join(store.dir, file.key), VIDEO);
  return file;
}

async function fundFile(fields: Record<string, unknown>, data: Buffer | string, published = true) {
  const project = await db.fundProject.create({ data: { title: '{"ru":"Проект"}', published } });
  const file = await db.fundFile.create({
    data: {
      projectId: project.id,
      kind: "IMAGE",
      mime: "image/jpeg",
      size: data.length,
      name: "фото.jpg",
      key: "orig.jpg",
      ...fields,
    },
  });
  await writeFile(path.join(store.dir, file.key), data);
  return file;
}

beforeEach(async () => {
  await wipe();
  await db.fundProject.deleteMany();
  await seedTypes();
  viewer.role = null;
  ffmpeg.runs = [];
  ffmpeg.fail = () => false;
  if (store.dir) await rm(store.dir, { recursive: true, force: true });
  store.dir = await mkdtemp(path.join(tmpdir(), "public-files-"));
});

afterAll(async () => {
  await db.fundProject.deleteMany();
  await rm(store.dir, { recursive: true, force: true });
});

describe("видео из сообщения", () => {
  it.each([
    ["video/mp4", "mp4"],
    ["video/quicktime", "mov"],
    ["video/webm", "webm"],
  ])("%s: посетитель получает копию, она делается один раз", async (mime, ext) => {
    const { id } = await attach({ mime, key: `video.${ext}` });
    for (const answer of await Promise.all([attachment(id), attachment(id), attachment(id)])) {
      expect(answer.status).toBe(200);
      expect(answer.headers.get("content-type")).toBe(mime);
      expect(await answer.text()).toBe(CLEAN);
    }
    expect(await (await attachment(id)).text()).toBe(CLEAN);

    expect(ffmpeg.runs).toHaveLength(1);
    const saved = await db.attachment.findUniqueOrThrow({ where: { id } });
    expect(saved.redactKey).toMatch(new RegExp(`\\.${ext}$`));
    // Это не размытие: отметки о разборе снимка остаются пустыми.
    expect(saved).toMatchObject({ redactBoxes: null, redactBy: null, redactedAt: null });
    expect(await listing()).toEqual([saved.redactKey, `video.${ext}`].sort());
  });

  it("отвечает на Range", async () => {
    const { id } = await attach();
    const answer = await attachment(id, "", { range: "bytes=0-4" });
    expect(answer.status).toBe(206);
    expect(answer.headers.get("content-range")).toBe(`bytes 0-4/${CLEAN.length}`);
    expect(await answer.text()).toBe("video");
  });

  it("копия не вышла — посетителю 404, своим оригинал, мусора нет", async () => {
    const silent = vi.spyOn(console, "error").mockImplementation(() => {});
    ffmpeg.fail = () => true;
    const { id } = await attach();

    expect((await attachment(id)).status).toBe(404);
    expect(await (await attachment(id, "?t=mine")).text()).toBe(VIDEO);
    viewer.role = "ADMIN";
    expect(await (await attachment(id)).text()).toBe(VIDEO);
    expect((await attachment(id, "?v=public")).status).toBe(404);
    expect(await listing()).toEqual(["video.mp4"]);
    silent.mockRestore();
  });

  it("незнакомая звуковая дорожка — вторая попытка с одной первой", async () => {
    ffmpeg.fail = (args) => args.includes("0:a?");
    const { id } = await attach();
    expect(await (await attachment(id)).text()).toBe(CLEAN);
    expect(ffmpeg.runs).toHaveLength(2);
  });
});

describe("файлы фонда", () => {
  const photo = () =>
    sharp({ create: { width: 30, height: 20, channels: 3, background: "#a03020" } })
      .jpeg()
      .withExif({ IFD0: { Make: "SecretPhone" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "42/1 52/1 0/1" } })
      .withMetadata({ orientation: 6 })
      .toBuffer();

  it("фото: посетителю без EXIF и уже повёрнутое, редактору оригинал", async () => {
    const original = await photo();
    const { id } = await fundFile({}, original);

    const answer = await fund(id);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-disposition")).toContain("attachment");
    const meta = await sharp(Buffer.from(await answer.arrayBuffer())).metadata();
    expect(meta).toMatchObject({ format: "jpeg", width: 20, height: 30 });
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();

    viewer.role = "ADMIN";
    const own = await fund(id);
    expect(own.headers.get("cache-control")).toBe("private, no-store");
    expect(Buffer.from(await own.arrayBuffer()).equals(original)).toBe(true);
  });

  it("битое фото — 404, а не оригинал", async () => {
    const silent = vi.spyOn(console, "error").mockImplementation(() => {});
    const { id } = await fundFile({}, "не картинка");
    expect((await fund(id)).status).toBe(404);
    expect(await listing()).toEqual(["orig.jpg"]);
    silent.mockRestore();
  });

  it("видео: копия, Range, и удаляется она вместе с файлом", async () => {
    const { id } = await fundFile({ kind: "VIDEO", mime: "video/mp4", name: "v.m4v", key: "v.m4v" }, VIDEO);
    const answer = await fund(id, "", { range: "bytes=0-" });
    expect(answer.status).toBe(206);
    expect(await answer.text()).toBe(CLEAN);
    expect(await readFile(path.join(store.dir, "v.public.m4v"), "utf8")).toBe(CLEAN);

    await deleteProjectFile(id);
    expect(existsSync(path.join(store.dir, "v.public.m4v"))).toBe(false);
    expect(await listing()).toEqual([]);
  });

  it("документ отдаётся как есть, черновик посетителю не виден", async () => {
    const document = { kind: "DOCUMENT", mime: "application/pdf", name: "a.pdf", key: "a.pdf" };
    expect(await (await fund((await fundFile(document, "pdf")).id)).text()).toBe("pdf");
    expect((await fund((await fundFile(document, "pdf", false)).id)).status).toBe(404);
  });
});
