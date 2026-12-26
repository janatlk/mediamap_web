"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { hashPassword, startSession, verifyPassword, endSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { ROLE } from "@/lib/enums";
import {
  ACCOUNT_ERRORS,
  ACCOUNT_LIMITS,
  loginSchema,
  passwordChangeSchema,
  registerSchema,
} from "@/lib/account-schema";
import { isStaff } from "@/lib/enums";
import { langOrDefault } from "@/lib/i18n/languages";
import { loginSucceeded, takeLoginSlot, takeRegisterSlot } from "./rate-limit";

// Аккаунт заявителя. Дело добровольное: анонимная подача остаётся основным
// путём, аккаунт лишь даёт историю сообщений на всех устройствах.

export type AccountState = { error?: string; email?: string; seconds?: number };

/*
  Кабинет на языке той страницы, с которой пришла форма.

  Раньше переход был прибит к /ru/account, и человек, заведший аккаунт на
  кыргызской версии — а она открывается по умолчанию, — оказывался в
  русском кабинете. Язык форма передаёт скрытым полем.
*/
const accountHref = (form: FormData) => `/${langOrDefault(form.get("lang"))}/account`;

const firstError = (issues: { message: string }[]) =>
  issues[0]?.message ?? ACCOUNT_ERRORS.wrong;

export async function register(
  _previous: AccountState,
  form: FormData,
): Promise<AccountState> {
  const parsed = registerSchema.safeParse({
    email: form.get("email") ?? "",
    password: form.get("password") ?? "",
    name: form.get("name") ?? "",
  });

  if (!parsed.success) {
    return {
      error: firstError(parsed.error.issues),
      email: String(form.get("email") ?? ""),
    };
  }

  const { email, password, name } = parsed.data;

  // До обращения к базе: ответ «почта занята» тоже стоит попытки. Опечатки
  // в форме отсеяны выше и в счёт не идут.
  const slot = await takeRegisterSlot();
  if (!slot.ok) return { error: ACCOUNT_ERRORS.wait, seconds: slot.seconds, email };

  const existing = await db.user.findUnique({ where: { email } });
  if (existing) return { error: ACCOUNT_ERRORS.taken, email };

  const user = await db.user.create({
    data: {
      email,
      name: name || null,
      passwordHash: await hashPassword(password),
      // Роль задаётся здесь, а не приходит из формы: в старом проекте её
      // брали из тела запроса, и администратором становился кто хотел.
      role: ROLE.REPORTER,
    },
  });

  await startSession(user.id);
  redirect(accountHref(form));
}

export async function signInAccount(
  _previous: AccountState,
  form: FormData,
): Promise<AccountState> {
  const parsed = loginSchema.safeParse({
    email: form.get("email") ?? "",
    password: form.get("password") ?? "",
  });

  const email = String(form.get("email") ?? "");
  if (!parsed.success) return { error: ACCOUNT_ERRORS.wrong, email };

  // Тот же счёт, что у входа в панель: пароль сотрудника подходит и сюда,
  // и без ограничения его подбирали бы здесь.
  const slot = await takeLoginSlot(parsed.data.email);
  if (!slot.ok) return { error: ACCOUNT_ERRORS.wait, seconds: slot.seconds, email };

  const user = await db.user.findUnique({ where: { email: parsed.data.email } });

  // Один ответ на все случаи: нет такого адреса, пароль не тот, вход только
  // через Google. Иначе форма подсказывает, какие адреса у нас заведены.
  if (
    !user ||
    !user.passwordHash ||
    !(await verifyPassword(parsed.data.password, user.passwordHash))
  ) {
    return { error: ACCOUNT_ERRORS.wrong, email };
  }

  // Сотруднику счёт обнулит только верный код с телефона, см. submitCode.
  if (!isStaff(user.role)) await loginSucceeded(user.email);
  await startSession(user.id);
  redirect(accountHref(form));
}

/**
 * Включает или выключает письма о решении по своим заявкам.
 *
 * Значение приходит галкой: невыбранная галка в форме не отправляется вовсе,
 * поэтому смотрим на присутствие поля, а не на его содержимое.
 */
export async function setEmailNotifications(form: FormData): Promise<void> {
  const { currentUser } = await import("@/lib/auth");
  const user = await currentUser();
  if (!user) return;

  await db.user.update({
    where: { id: user.id },
    data: { notifyByEmail: form.get("notify") !== null },
  });

  revalidatePath("/[lang]/account", "page");
}

export type PasswordState = { error?: string; done?: boolean; seconds?: number };

/**
 * Смена собственного пароля.
 *
 * Раньше пароль менялся только скриптом на сервере, то есть через
 * администратора — и сотрудники сидели с паролями, которые кто-то им
 * присылал в мессенджере.
 *
 * Все прочие сессии закрываем: смена пароля обычно и значит «кто-то мог
 * его знать». Текущая остаётся, иначе человек тут же вылетел бы сам.
 */
export async function changePassword(
  _previous: PasswordState,
  form: FormData,
): Promise<PasswordState> {
  const { currentUser } = await import("@/lib/auth");
  const who = await currentUser();
  if (!who) return { error: ACCOUNT_ERRORS.wrong };
  // Сотрудник без введённого кода — ещё не доказано, что это он. Иначе
  // угадавший пароль сменил бы его и закрыл хозяину все сессии.
  if (who.staffPending) redirect("/admin/2fa");

  const parsed = passwordChangeSchema.safeParse({
    current: form.get("current") ?? "",
    password: form.get("password") ?? "",
  });
  if (!parsed.success) return { error: firstError(parsed.error.issues) };

  const user = await db.user.findUnique({ where: { id: who.id } });
  if (!user?.passwordHash) return { error: ACCOUNT_ERRORS.wrong };

  // Текущий пароль здесь тоже можно подбирать — с чужого открытого
  // ноутбука. Счёт общий со входом.
  const slot = await takeLoginSlot(user.email);
  if (!slot.ok) return { error: ACCOUNT_ERRORS.wait, seconds: slot.seconds };

  if (!(await verifyPassword(parsed.data.current, user.passwordHash))) {
    return { error: ACCOUNT_ERRORS.currentWrong };
  }

  // У сотрудников порог длиннее: их аккаунт открывает чужие сообщения.
  const min = isStaff(user.role)
    ? ACCOUNT_LIMITS.STAFF_PASSWORD_MIN
    : ACCOUNT_LIMITS.PASSWORD_MIN;
  if (parsed.data.password.length < min) {
    return { error: ACCOUNT_ERRORS.passwordShort };
  }

  if (await verifyPassword(parsed.data.password, user.passwordHash)) {
    return { error: ACCOUNT_ERRORS.samePassword };
  }

  await db.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(parsed.data.password) },
  });

  const { currentSessionId } = await import("@/lib/auth");
  const keep = await currentSessionId();
  await db.session.deleteMany({
    where: { userId: user.id, ...(keep ? { id: { not: keep } } : {}) },
  });

  // Сотруднику счёт обнуляет только код с телефона, см. submitCode.
  if (!isStaff(user.role)) await loginSucceeded(user.email);

  return { done: true };
}

export async function signOutAccount(form: FormData): Promise<void> {
  await endSession();
  redirect(`/${langOrDefault(form.get("lang"))}`);
}

/**
 * Привязывает к аккаунту сообщения, поданные анонимно с этого браузера.
 *
 * Вызывается после входа со списком ключей из localStorage. Берём только
 * те, что ещё ничьи: чужое сообщение по подобранному ключу присвоить
 * нельзя, а свой ключ знает только тот, кто подавал.
 */
export async function adoptReports(tokens: string[]): Promise<number> {
  const { currentUser } = await import("@/lib/auth");
  const user = await currentUser();
  if (!user) return 0;

  const clean = tokens.filter((token) => typeof token === "string" && token).slice(0, 50);
  if (clean.length === 0) return 0;

  const result = await db.report.updateMany({
    where: { receiptToken: { in: clean }, authorId: null },
    data: { authorId: user.id },
  });

  return result.count;
}
