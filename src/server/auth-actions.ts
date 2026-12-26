"use server";

import { redirect } from "next/navigation";

import { db } from "@/lib/db";
import { endSession, startSession, verifyPassword } from "@/lib/auth";
import { isStaff } from "@/lib/enums";
import { takeLoginSlot } from "./rate-limit";

// Вход и выход сотрудников.

export type LoginState = { error?: string; seconds?: number };

export async function signIn(
  _previous: LoginState,
  form: FormData,
): Promise<LoginState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");

  if (!email || !password) return { error: "empty" };

  // Перебор пароля: после пяти попыток подряд форма замолкает на время.
  const slot = await takeLoginSlot(email);
  if (!slot.ok) return { error: "wait", seconds: slot.seconds };

  const user = await db.user.findUnique({ where: { email } });

  // Пароля может не быть вовсе: человек заводил вход через Google или
  // Facebook. Ответ всё равно один и тот же — иначе форма превращается в
  // способ узнать, какие адреса у нас заведены и как именно они входят.
  if (
    !user ||
    !user.passwordHash ||
    !(await verifyPassword(password, user.passwordHash))
  ) {
    return { error: "wrong" };
  }

  // В панель по этой форме проходят только сотрудники.
  if (!isStaff(user.role)) return { error: "wrong" };

  // Счёт попыток здесь не обнуляем: впереди ещё код с телефона, и считается
  // он там же. Обнулит его submitCode, когда код подойдёт.
  await startSession(user.id);
  redirect("/admin");
}

export async function signOut(): Promise<void> {
  await endSession();
  redirect("/admin/login");
}
