import { spawn } from "node:child_process";
import { once } from "node:events";

import { afterAll, beforeAll, expect, it } from "vitest";

import { db } from "@/lib/db";
import { wipe } from "./db-helpers";

/*
  Базу пишут три процесса, поэтому столкновение проверяем с настоящим
  вторым процессом: внутри одного Prisma сама ставит записи в очередь.
*/

const HOLDER = `
  const { createClient } = require("@libsql/client/sqlite3");
  (async () => {
    const tx = await createClient({ url: process.env.DATABASE_URL, timeout: 5000 }).transaction("write");
    console.log("held");
    setTimeout(async () => { await tx.commit(); process.exit(0); }, 700);
  })();
`;

beforeAll(wipe);
afterAll(wipe);

it("запись дожидается соседнего процесса, а чтение не ждёт", async () => {
  expect(await db.$queryRawUnsafe("PRAGMA journal_mode")).toEqual([{ journal_mode: "wal" }]);

  const holder = spawn(process.execPath, ["-e", HOLDER], { stdio: ["ignore", "pipe", "inherit"] });
  const done = once(holder, "exit");
  await once(holder.stdout, "data");

  const start = Date.now();
  await db.user.count();
  expect(Date.now() - start).toBeLessThan(400);

  await db.user.create({ data: { email: "waits@example.org", role: "REPORTER" } });
  await done;
  expect(await db.user.count()).toBe(1);
}, 15_000);
