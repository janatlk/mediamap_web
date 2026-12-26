import { PrismaLibSql } from "@prisma/adapter-libsql";
import { PrismaClient } from "@/generated/prisma";

// Кэш в globalThis нужен для дева: Next перезагружает модули на каждую
// правку, и без него соединения копятся, пока база не ляжет.

/*
  В базу пишут три процесса: сайт и два почасовых сборщика. Нужны обе
  настройки сразу, проверено нагрузкой из двух процессов (декабрь 2026):

    без них — второй писатель получает отказ мгновенно, а сорвавшаяся
    запись может оставить базу запертой до перезапуска сайта;
    только ожидание — хуже: процессы ждут друг друга по полминуты;
    журнал WAL и ожидание — столкновения проходят незаметно.

  Поэтому WAL включаем сами при каждом подключении, а не разовой командой:
  у базы, восстановленной или созданной заново, его могло бы не оказаться.
  Для базы, где он уже включён, это пустая операция.

  WAL держит свежие записи в соседних файлах -wal и -shm. Копировать базу
  через cp нельзя — только через .backup, см. docs/deploy.md.
*/
const BUSY_TIMEOUT_MS = 5000;

class SharedSqlite extends PrismaLibSql {
  async connect() {
    const connection = await super.connect();
    await connection.executeScript("PRAGMA journal_mode = WAL");
    return connection;
  }
}

const createClient = () =>
  new PrismaClient({
    adapter: new SharedSqlite({
      url: process.env.DATABASE_URL ?? "file:./prisma/dev.db",
      timeout: BUSY_TIMEOUT_MS,
    }),
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

const globalForPrisma = globalThis as unknown as {
  prisma?: ReturnType<typeof createClient>;
};

export const db = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = db;
}
