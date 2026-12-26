import { expect, test, type Page } from "@playwright/test";

// Вложения к сообщению: список на экране и то, что уйдёт на сервер, — одно и то же.

const STORY =
  "В комментариях под постом о приезжих пишут, что их надо выгнать из города и не пускать на рынки.";

// Настоящий белый снимок восемь на восемь: сервер картинку читает, а не верит типу.
const PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWP4jwMwDC0JALoev0GybL49AAAAAElFTkSuQmCC",
  "base64",
);

const image = (name: string, buffer = PICTURE) => ({ name, mimeType: "image/png", buffer });

const files = (page: Page) => page.locator('input[name="files"]');

/** Имена в самом input — их и прочитает сервер. */
const held = (page: Page) =>
  files(page).evaluate((input: HTMLInputElement) =>
    Array.from(input.files ?? []).map((file) => file.name),
  );

const shown = (page: Page) => page.locator("main form li > span:first-child").allInnerTexts();

async function expectFiles(page: Page, names: string[]) {
  await expect.poll(() => shown(page)).toEqual(names);
  expect(await held(page)).toEqual(names);
}

/** До загрузки JS список рисовать некому, и выбор ушёл бы мимо. */
async function choose(page: Page, picked: ReturnType<typeof image>[]) {
  await expect(async () => {
    await files(page).setInputFiles(picked);
    await expect(page.locator("main form li").first()).toBeVisible({ timeout: 1_000 });
  }).toPass();
}

test("ошибка сервера не теряет ни файлы, ни поля, ни согласие", async ({ page }) => {
  await page.goto("/ru/report");
  await choose(page, [image("one.png"), image("two.png")]);

  const form = page.locator("main form").first();
  const type = form.locator('input[name="typeSlug"][value="hate-speech"]');
  const consent = form.locator('input[name="consent"]');
  await type.check({ force: true });
  await form.locator('textarea[name="story"]').fill(STORY);
  await form.locator('input[name="happenedAt"]').fill("2026-01-15");
  await form.locator('input[name="city"]').fill("Ош");
  await consent.check({ force: true });

  // Ссылку проверяет только сервер. Дважды: сброс формы бывает после
  // каждого ответа, а не только после первого.
  for (const link of ["не ссылка", "опять не ссылка"]) {
    await form.locator('input[name="link"]').fill(link);
    const answered = page.waitForResponse((response) => response.request().method() === "POST");
    await form.locator('button[type="submit"]').click();
    await (await answered).finished();
    await expect(form.locator("#link-error")).toBeVisible();
    await expect(form.locator('button[type="submit"]')).toBeEnabled();

    await expectFiles(page, ["one.png", "two.png"]);
    await expect(type).toBeChecked();
    await expect(consent).toBeChecked();
    await expect(form.locator('textarea[name="story"]')).toHaveValue(STORY);
    await expect(form.locator('input[name="happenedAt"]')).toHaveValue("2026-01-15");
    await expect(form.locator('input[name="city"]')).toHaveValue("Ош");
    await expect(form.locator('input[name="link"]')).toHaveValue(link);
  }

  await form.locator('input[name="link"]').fill("https://facebook.com/groups/1/posts/2");
  await form.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/ru\/report\/sent\/[0-9a-f-]{36}$/, { timeout: 60_000 });
});

test("повтор, чужой тип и тяжёлый файл не вытесняют выбранные", async ({ page }) => {
  await page.goto("/ru/report");
  await choose(page, [image("one.png"), image("two.png")]);
  const form = page.locator("main form").first();

  await files(page).setInputFiles([
    { name: "doc.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") },
  ]);
  await expect(form).toContainText("Такие файлы мы не принимаем");
  await expectFiles(page, ["one.png", "two.png"]);

  await files(page).setInputFiles([image("heavy.png", Buffer.alloc(8 * 1024 * 1024 + 1))]);
  await expect(form).toContainText("Файл слишком тяжёлый: изображение до 8 МБ");
  await expectFiles(page, ["one.png", "two.png"]);

  // Повтор — тот же файл с тем же временем правки, поэтому берём его из input.
  await files(page).evaluate((input: HTMLInputElement) => {
    const box = new DataTransfer();
    box.items.add(input.files![0]);
    input.files = box.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expectFiles(page, ["one.png", "two.png"]);

  await page.getByRole("button", { name: "Убрать: one.png" }).click();
  await expectFiles(page, ["two.png"]);
});

test("файлы тяжелее общего потолка не прикладываются", async ({ page }) => {
  await page.goto("/ru/report");
  await choose(page, [image("one.png")]);

  // Файлы создаём в странице: Playwright не передаёт больше 50 МБ за раз.
  await files(page).evaluate((input: HTMLInputElement) => {
    const box = new DataTransfer();
    for (const name of ["a.mp4", "b.mp4"]) {
      box.items.add(
        new File([new Uint8Array(25 * 1024 * 1024)], name, { type: "video/mp4" }),
      );
    }
    input.files = box.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });

  await expect(page.locator("main form")).toContainText("вместе файлы тяжелее 48 МБ");
  await expectFiles(page, ["one.png", "a.mp4"]);
});
