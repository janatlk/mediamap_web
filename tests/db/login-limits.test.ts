import { execFileSync } from "node:child_process";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", async () => {
  const mocks = await import("./next-mocks");
  return { cookies: mocks.cookiesMock, headers: mocks.headersMock };
});
vi.mock("next/navigation", async () => ({
  redirect: (await import("./next-mocks")).redirectMock,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { currentUser, hashPassword, verifyPassword } from "@/lib/auth";
import { db } from "@/lib/db";
import { seal } from "@/lib/secret-box";
import { codeAt, currentStep, newTotpSecret } from "@/lib/totp";
import { changePassword, register, signInAccount } from "@/server/account-actions";
import { signIn } from "@/server/auth-actions";
import { submitCode } from "@/server/twofa-actions";
import { wipe } from "./db-helpers";
import { redirectOf, resetRequest } from "./next-mocks";

const PASSWORD = "верный-пароль-123";

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

/** Почта своя у каждого теста: счёт живёт в памяти и между тестами не чистится. */
let counter = 0;
let email = "";
let secret = "";

const makeUser = async (role: string) => {
  secret = newTotpSecret();
  return db.user.create({
    data: {
      email,
      role,
      passwordHash: await hashPassword(PASSWORD),
      ...(role === "REPORTER" ? {} : { totpSecret: seal(secret), totpEnabledAt: new Date() }),
    },
  });
};

const enter = (password: string) => signInAccount({}, form({ email, password }));

/** Заведомо неверный код: не совпадает ни с одним из принимаемых шагов. */
const wrongCode = () => {
  const step = currentStep();
  const near = [-2, -1, 0, 1, 2].map((drift) => codeAt(secret, step + drift));
  return ["000000", "111111", "222222", "333333", "444444", "555555"].find(
    (code) => !near.includes(code),
  )!;
};

beforeEach(async () => {
  vi.stubEnv("SECRETS_KEY", "ключ-для-тестов-не-короче-тридцати-двух-знаков");
  await wipe();
  resetRequest();
  counter += 1;
  email = `limit-${counter}@example.kg`;
});

describe("вход в кабинет", () => {
  it("шестая попытка с одного адреса ждёт, даже с верным паролем", async () => {
    await makeUser("REPORTER");
    for (let i = 0; i < 5; i += 1) expect((await enter("x")).error).toBe("wrong");
    expect(await enter(PASSWORD)).toEqual({ error: "wait", seconds: 60, email });
    expect(await db.session.count()).toBe(0);
  });

  it("со сменой адресов упирается в счёт по записи, и почты такой может не быть", async () => {
    for (let i = 0; i < 10; i += 1) {
      resetRequest();
      expect((await enter("x")).error).toBe("wrong");
    }
    resetRequest();
    expect((await enter("x")).error).toBe("wait");
  });

  it("счёт общий с входом в панель", async () => {
    await makeUser("ADMIN");
    for (let i = 0; i < 10; i += 1) {
      resetRequest();
      await enter("x");
    }
    resetRequest();
    expect((await signIn({}, form({ email, password: PASSWORD }))).error).toBe("wait");
  });

  it("удачные входы с одного адреса в паузу не упираются", async () => {
    await makeUser("REPORTER");
    for (let i = 0; i < 7; i += 1) expect(await redirectOf(enter(PASSWORD))).toBe("/ky/account");
  });

  it("вход в свой аккаунт не стирает неудачи по чужим", async () => {
    await makeUser("REPORTER");
    for (let i = 0; i < 5; i += 1) {
      await signInAccount({}, form({ email: `victim-${i}@example.kg`, password: "x" }));
      if (i < 4) await redirectOf(enter(PASSWORD));
    }
    expect((await enter(PASSWORD)).error).toBe("wait");
  });
});

describe("код сотрудника", () => {
  for (const [name, enterPassword] of [
    ["панель", () => signIn({}, form({ email, password: PASSWORD }))],
    ["кабинет", () => enter(PASSWORD)],
  ] as const) {
    it(`верный пароль через ${name} не обнуляет счёт кодов`, async () => {
      await makeUser("ADMIN");
      // Пароль и код по очереди, каждый раз с нового адреса: 5 × 2 = 10.
      for (let i = 0; i < 5; i += 1) {
        resetRequest();
        await redirectOf(enterPassword());
        expect((await submitCode({}, form({ code: wrongCode() }))).error).toBe("wrong");
      }
      resetRequest();
      expect((await enterPassword()).error).toBe("wait");
    });
  }

  it("принятый код открывает панель и обнуляет счёт записи", async () => {
    await makeUser("ADMIN");
    for (let i = 0; i < 8; i += 1) {
      resetRequest();
      await enter("x");
    }
    resetRequest();
    await redirectOf(signIn({}, form({ email, password: PASSWORD })));
    const code = codeAt(secret, currentStep());
    expect(await submitCode({}, form({ code }))).toEqual({ ok: true });
    expect((await currentUser())?.role).toBe("ADMIN");

    // Без обнуления записи следующая попытка была бы одиннадцатой.
    resetRequest();
    expect((await enter("x")).error).toBe("wrong");
  });

  it("до ввода кода пароль сменить нельзя: отправляем на ввод кода", async () => {
    const user = await makeUser("ADMIN");
    await redirectOf(enter(PASSWORD));

    const to = await redirectOf(
      changePassword({}, form({ current: PASSWORD, password: "совсем-новый-пароль" })),
    );

    expect(to).toBe("/admin/2fa");
    const after = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(await verifyPassword(PASSWORD, after.passwordHash!)).toBe(true);
  });
});

describe("смена пароля", () => {
  it("подбор текущего пароля останавливается", async () => {
    await makeUser("REPORTER");
    await redirectOf(enter(PASSWORD));
    const attempt = (current: string) =>
      changePassword({}, form({ current, password: "новый-пароль-123" }));
    for (let i = 0; i < 5; i += 1) expect((await attempt("x")).error).toBe("currentWrong");
    expect(await attempt(PASSWORD)).toEqual({ error: "wait", seconds: 60 });
  });
});

describe("регистрация", () => {
  it("десять аккаунтов с адреса заводит, одиннадцатый ждёт, другой адрес — нет", async () => {
    const create = (name: string) =>
      register({}, form({ email: `${name}-${email}`, password: "12345678" }));
    // Опечатка в форме попытки не стоит.
    await register({}, form({ email, password: "1" }));
    for (let i = 0; i < 10; i += 1) await redirectOf(create(`r${i}`));
    expect(await create("late")).toEqual({
      error: "wait",
      seconds: 60,
      email: `late-${email}`,
    });
    expect(await db.user.count()).toBe(10);

    resetRequest();
    await redirectOf(create("late"));
  });
});

describe("scripts/create-admin.ts", () => {
  it("сброс пароля закрывает сессии этого человека, но не чужие", async () => {
    // Скрипт пишет в базу из окружения: чужую, не тестовую, трогать нельзя.
    expect(process.env.DATABASE_URL).toBe("file:./prisma/vitest.db");

    const user = await makeUser("ADMIN");
    const other = await db.user.create({ data: { email: `other-${email}` } });
    const expiresAt = new Date(Date.now() + 86_400_000);
    await db.session.create({ data: { userId: user.id, expiresAt } });
    await db.session.create({ data: { userId: user.id, expiresAt } });
    await db.session.create({ data: { userId: other.id, expiresAt } });

    execFileSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/create-admin.ts"], {
      env: { ...process.env, ADMIN_EMAIL: email, ADMIN_PASSWORD: "сброшенный-пароль" },
      stdio: "pipe",
    });

    expect((await db.session.findMany()).map((item) => item.userId)).toEqual([other.id]);
    const after = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(await verifyPassword("сброшенный-пароль", after.passwordHash!)).toBe(true);
    expect(after.role).toBe("ADMIN");
  }, 30_000);
});
