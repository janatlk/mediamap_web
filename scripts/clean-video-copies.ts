/**
 * Заранее сделать копии без метаданных для опубликованных видео.
 *
 * Зачем (декабрь 2026): телефон пишет в видео координаты съёмки, поэтому
 * посетителю уходит только копия без них. Сайт делает её сам при первом
 * обращении; скрипт нужен, чтобы первый посетитель не ждал и чтобы сразу
 * увидеть файлы, с которыми ffmpeg не справился, — на сайте они не видны.
 *
 * Запуск на сервере, после выкладки, от имени пользователя сайта (иначе
 * копии достанутся другому владельцу, и сайт не сможет их удалить):
 *   npx tsx scripts/clean-video-copies.ts           — только показать
 *   npx tsx scripts/clean-video-copies.ts --apply   — сделать
 *
 * Повторять можно сколько угодно: готовые копии остаются как есть.
 */
// Адрес базы скрипт сам не видит: сервис получает его из systemd, а здесь
// читаем .env явно.
import "dotenv/config";

import { db } from "../src/lib/db";
import { ATTACHMENT_KIND, REPORT_STATUS } from "../src/lib/enums";
import { FUND_KIND } from "../src/lib/fund-rules";
import { publicFile, publicKeyOf } from "../src/server/fund";
import { publicCopy } from "../src/server/redact";
import { sizeOf } from "../src/server/storage";

type Job = { label: string; make: () => Promise<unknown> };

async function missing(): Promise<Job[]> {
  const jobs: Job[] = [];

  const attachments = await db.attachment.findMany({
    where: {
      kind: ATTACHMENT_KIND.VIDEO,
      public: true,
      redactKey: null,
      report: { status: REPORT_STATUS.APPROVED },
    },
    select: { id: true, report: { select: { publicId: true } } },
    orderBy: { createdAt: "asc" },
  });
  for (const { id, report } of attachments) {
    jobs.push({ label: `${report.publicId} ${id}`, make: () => publicCopy(id) });
  }

  const fund = await db.fundFile.findMany({
    where: { kind: FUND_KIND.VIDEO, project: { published: true } },
    orderBy: { createdAt: "asc" },
  });
  for (const file of fund) {
    const key = publicKeyOf(file);
    if (key && (await sizeOf(key)) === null) {
      jobs.push({ label: `фонд, проект ${file.projectId} ${file.id}`, make: () => publicFile(file) });
    }
  }

  return jobs;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const jobs = await missing();
  console.log(`видео без копии: ${jobs.length}${apply ? "" : " (пробный запуск, ничего не пишем)"}`);

  let failed = 0;
  // По одному: рядом на том же сервере работает сайт.
  for (const { label, make } of jobs) {
    if (!apply) {
      console.log(label);
      continue;
    }
    const done = await make();
    if (!done) failed += 1;
    console.log(`${label} → ${done ? "готово" : "не вышло"}`);
  }

  if (apply) console.log(`сделано: ${jobs.length - failed}, не вышло: ${failed}`);
  if (failed) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
