import { describe, expect, it } from "vitest";

import { FILES_BUDGET, pickFiles } from "@/components/report/pick-files";
import { LIMITS } from "@/lib/attachment-rules";

const MB = 1024 * 1024;

/** Файл нужного веса без настоящих мегабайт в памяти. */
function file(name: string, size = 1000, type = "image/png"): File {
  const made = new File(["x"], name, { type, lastModified: 1 });
  Object.defineProperty(made, "size", { value: size });
  return made;
}

const names = (files: File[]) => files.map((one) => one.name);

describe("pickFiles", () => {
  it("добавляет к уже выбранным, не теряя их", () => {
    const { files, refused } = pickFiles([file("a.png")], [file("b.png")]);
    expect(names(files)).toEqual(["a.png", "b.png"]);
    expect(refused).toBeNull();
  });

  it("повтор и пустой файл пропускает молча, набор остаётся", () => {
    const have = [file("a.png"), file("b.png")];
    const { files, refused } = pickFiles(have, [file("a.png"), file("c.png", 0)]);
    expect(names(files)).toEqual(["a.png", "b.png"]);
    expect(refused).toBeNull();
  });

  it("чужой тип не отменяет ни выбранные, ни соседние файлы", () => {
    const { files, refused } = pickFiles(
      [file("a.png")],
      [file("b.pdf", 1000, "application/pdf"), file("c.png")],
    );
    expect(names(files)).toEqual(["a.png", "c.png"]);
    expect(refused).toBe("wrongType");
  });

  it("у снимка и видео свои потолки, ровно потолок ещё можно", () => {
    expect(pickFiles([], [file("a.png", LIMITS.IMAGE_BYTES)]).refused).toBeNull();
    expect(pickFiles([], [file("a.png", LIMITS.IMAGE_BYTES + 1)])).toEqual({
      files: [],
      refused: "tooBig",
    });
    expect(pickFiles([], [file("a.mp4", LIMITS.VIDEO_BYTES, "video/mp4")]).refused).toBeNull();
    expect(pickFiles([], [file("a.mp4", LIMITS.VIDEO_BYTES + 1, "video/mp4")]).refused).toBe(
      "tooBig",
    );
  });

  it("лишние по числу не берёт", () => {
    const many = Array.from({ length: LIMITS.FILES + 1 }, (_, at) => file(`${at}.png`));
    const { files, refused } = pickFiles([], many);
    expect(files).toHaveLength(LIMITS.FILES);
    expect(refused).toBe("tooMany");
  });

  it("общий вес считает вместе с уже выбранными", () => {
    const have = [file("a.mp4", 30 * MB, "video/mp4")];
    const { files, refused } = pickFiles(have, [
      file("b.mp4", 20 * MB, "video/mp4"),
      file("c.png", 1 * MB),
    ]);
    expect(names(files)).toEqual(["a.mp4", "c.png"]);
    expect(refused).toBe("tooHeavy");
  });

  it("оставляет в запросе место под саму форму", () => {
    const have = [file("a.mp4", 30 * MB, "video/mp4")];
    const rest = FILES_BUDGET - 30 * MB;
    expect(FILES_BUDGET).toBeLessThan(LIMITS.TOTAL_BYTES);
    expect(pickFiles(have, [file("b.mp4", rest, "video/mp4")]).refused).toBeNull();
    expect(pickFiles(have, [file("b.mp4", rest + 1, "video/mp4")]).refused).toBe("tooHeavy");
  });
});
