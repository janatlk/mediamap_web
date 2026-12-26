/**
 * Перерисовать публичные копии снимков по уже сохранённым прямоугольникам.
 *
 * Зачем (декабрь 2026): у фото с EXIF-поворотом размытие ложилось не до
 * низа, а у снимков с пустым списком копии не было вовсе. Модель не
 * спрашиваем, прямоугольники и отметку «кто решил» не меняем.
 *
 * Запуск на сервере, после выкладки:
 *   npx tsx scripts/regenerate-redacted.ts           — только показать
 *   npx tsx scripts/regenerate-redacted.ts --apply   — записать
 *
 * Повторять можно сколько угодно: верные копии остаются как есть.
 */
// Адрес базы скрипт сам не видит: сервис получает его из systemd, а здесь
// читаем .env явно.
import "dotenv/config";

import { db } from "../src/lib/db";
import { ATTACHMENT_KIND } from "../src/lib/enums";
import { regenerateCopy, type CopyResult } from "../src/server/redact";

async function main() {
  const apply = process.argv.includes("--apply");
  const files = await db.attachment.findMany({
    where: { kind: ATTACHMENT_KIND.IMAGE, redactBoxes: { not: null } },
    select: { id: true, report: { select: { publicId: true } } },
    orderBy: { createdAt: "asc" },
  });

  console.log(`снимков: ${files.length}${apply ? "" : " (пробный запуск, ничего не пишем)"}`);
  const total: Record<CopyResult, number> = { same: 0, changed: 0, skipped: 0, failed: 0 };
  // По одному: снимки большие, а рядом на том же сервере работает сайт.
  for (const file of files) {
    const result = await regenerateCopy(file.id, { apply }).catch((error): CopyResult => {
      console.error(error);
      return "failed";
    });
    total[result] += 1;
    if (result !== "same") console.log(`${file.report.publicId} ${file.id} → ${result}`);
  }
  console.log(
    `${apply ? "обновлено" : "надо обновить"}: ${total.changed}, верных: ${total.same}, ` +
      `пропущено: ${total.skipped}, не вышло: ${total.failed}`,
  );
  if (total.failed) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
