import { describe, expect, it } from "vitest";

import { ruleFor } from "@/lib/attachment-rules";
import { cleanVideoArgs } from "@/server/redact";

const args = (mime: string) => cleanVideoArgs(mime, "in", "out")!;
const after = (list: string[], flag: string) =>
  list.flatMap((item, index) => (item === flag ? [list[index + 1]] : []));

describe("аргументы ffmpeg для копии без метаданных", () => {
  it.each([
    ["video/mp4", "mov", "mp4", true],
    ["video/quicktime", "mov", "mov", true],
    ["video/webm", "matroska", "webm", false],
  ])("%s остаётся в своём контейнере", (mime, demuxer, muxer, faststart) => {
    expect(ruleFor(mime)).not.toBeNull();
    const list = args(mime);
    expect(after(list, "-f")).toEqual([demuxer, muxer]);
    expect(list.includes("+faststart")).toBe(faststart);
    expect(list.at(-1)).toBe("out");
  });

  it("берёт только картинку и звук, без метаданных и глав, без пережатия", () => {
    const list = args("video/mp4");
    expect(after(list, "-map")).toEqual(["0:V", "0:a?"]);
    expect(after(list, "-map_metadata")).toEqual(["-1"]);
    expect(after(list, "-map_metadata:s")).toEqual(["-1"]);
    expect(after(list, "-map_chapters")).toEqual(["-1"]);
    expect(after(list, "-c")).toEqual(["copy"]);
  });

  it("формат и доступ только к диску заданы до входного файла", () => {
    const list = args("video/mp4");
    expect(after(list, "-protocol_whitelist")).toEqual(["file"]);
    expect(list.indexOf("-protocol_whitelist")).toBeLessThan(list.indexOf("-i"));
    expect(list.indexOf("-f")).toBeLessThan(list.indexOf("-i"));
  });

  it("незнакомый тип не берёмся чистить", () => {
    expect(cleanVideoArgs("video/x-msvideo", "in", "out")).toBeNull();
  });
});
