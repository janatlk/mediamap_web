/**
 * Сбор данных по расписанию: все проекты с включённым «по расписанию».
 *
 *   npm run collect:run           — все такие проекты
 *   npm run collect:run 3         — один проект, номер 3
 *
 * Запускается таймером mediamap-collect.timer, раз в час.
 */

import "dotenv/config";

import { db } from "../src/lib/db";
import { runProject, runScheduled } from "../src/server/collect/run";

async function main(): Promise<void> {
  const only = Number(process.argv[2]);
  const results = only ? [await runProject(only, "консоль")] : await runScheduled();

  if (results.length === 0) console.log("проектов со сбором по расписанию нет");
  for (const result of results) {
    console.log(
      `запуск ${result.runId}: ${result.status}, найдено ${result.found}, сохранено ${result.kept}, повторов ${result.duplicates}`,
    );
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
