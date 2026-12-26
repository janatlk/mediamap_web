/**
 * Опубликованные случаи, в которых похоже остались личные данные.
 *
 *   npx tsx scripts/find-personal-data.ts
 *
 * До декабря 2026 рассказ заявителя выходил на сайт как прислан, и
 * поправить его было нечем. Прогон говорит, какие случаи открыть в панели.
 *
 * Только читает. Печатает номер случая, поле и вид находки, но не сами
 * данные: вывод оседает в журналах и переписке, и телефон там был бы ещё
 * одной публикацией. Имена так не найти — их видно только глазами.
 */

import "dotenv/config";

import { db } from "../src/lib/db";
import { findPersonalData } from "../src/lib/personal-data";
import { loadCase, loadCaseIds } from "../src/server/case-data";

async function main(): Promise<void> {
  const ids = await loadCaseIds();
  let withData = 0;

  for (const id of ids) {
    // Тем же запросом, что и страница случая: проверяем ровно то, что видно.
    const item = await loadCase(id);
    if (!item) continue;

    const checks = Object.values(item.ai?.checks ?? {}).map((check) => check?.explanation);
    const fields: [string, (string | null | undefined)[]][] = [
      ["рассказ", [item.comment]],
      ["заголовок", [item.headline]],
      ["ссылка", [item.link]],
      ["город", [item.city]],
      ["имя файла", item.attachments.map((file) => file.name)],
      // Не заявитель писал, но модель цитирует его слова.
      ["разбор ИИ", [item.ai?.explanation, ...checks]],
      ["пояснение проверяющего", [item.moderatorComment]],
    ];

    const lines = fields.flatMap(([name, texts]) => {
      const kinds = new Set(texts.flatMap((text) => findPersonalData(text).map((found) => found.kind)));
      return kinds.size > 0 ? [`${name}: ${[...kinds].join(", ")}`] : [];
    });
    if (lines.length === 0) continue;

    withData += 1;
    console.log(`${id} — ${lines.join("; ")}`);
  }

  console.log(`\nопубликовано: ${ids.length}, с находками: ${withData}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
