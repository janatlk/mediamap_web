"use server";

import { redirect } from "next/navigation";

import { currentUser, markSessionVerified } from "@/lib/auth";
import { db } from "@/lib/db";
import { open } from "@/lib/secret-box";
import { verifyTotp } from "@/lib/totp";
import { loginSucceeded, takeLoginSlot } from "./rate-limit";

// Второй шаг входа в панель: код из приложения на телефоне.

export type CodeState = {
  error?: "empty" | "wrong" | "wait" | "nosecret";
  seconds?: number;
  /** Код принят: страница перезагрузится в панель целиком, с меню. */
  ok?: boolean;
};

export async function submitCode(_previous: CodeState, form: FormData): Promise<CodeState> {
  const user = await currentUser();
  if (!user) redirect("/admin/login");
  if (!user.staffPending) redirect("/admin");

  const code = String(form.get("code") ?? "").replace(/\s/g, "");
  if (!code) return { error: "empty" };

  // Тот же счёт, что у пароля: шесть цифр перебираются быстро.
  const slot = await takeLoginSlot(user.email);
  if (!slot.ok) return { error: "wait", seconds: slot.seconds };

  const row = await db.user.findUnique({
    where: { id: user.id },
    select: { totpSecret: true, totpLastStep: true, totpEnabledAt: true },
  });
  if (!row?.totpSecret) return { error: "nosecret" };

  const step = verifyTotp(open(row.totpSecret), code, row.totpLastStep);
  if (step === null) return { error: "wrong" };

  await db.user.update({
    where: { id: user.id },
    data: {
      totpLastStep: step,
      // Первый верный код и есть подтверждение, что приложение настроено.
      totpEnabledAt: row.totpEnabledAt ?? new Date(),
    },
  });
  await markSessionVerified();
  await loginSucceeded(user.email);
  // Не redirect: при переходе из серверного действия макет панели не
  // перерисовывается, и человек попадал в панель без меню.
  return { ok: true };
}
