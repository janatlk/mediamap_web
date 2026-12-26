import { z } from "zod";

// Проверка данных при регистрации и входе заявителя.

export const ACCOUNT_ERRORS = {
  emailInvalid: "emailInvalid",
  passwordShort: "passwordShort",
  nameLong: "nameLong",
  taken: "taken",
  wrong: "wrong",
  currentWrong: "currentWrong",
  samePassword: "samePassword",
  wait: "wait",
} as const;

/**
 * Текст ошибки на языке страницы.
 *
 * Короткую паузу называем секундами, длинную — минутами, как при подаче
 * сообщения. Незнакомый код — общий ответ «не подошло».
 */
export function accountErrorText(
  errors: { wrong: string; wait: string; waitMinutes: string },
  code: string,
  seconds?: number,
): string {
  if (code === ACCOUNT_ERRORS.wait && seconds !== undefined) {
    return seconds < 90
      ? errors.wait.replace("{n}", String(seconds))
      : errors.waitMinutes.replace("{n}", String(Math.ceil(seconds / 60)));
  }
  // Код может прийти и из адресной строки: без числа паузу не показать.
  if (code.startsWith("wait")) return errors.wrong;
  return (errors as Record<string, string>)[code] ?? errors.wrong;
}

// Восемь символов, а не двенадцать как у сотрудников: у заявителя за
// аккаунтом нет ни чужих данных, ни права что-то менять на сайте, и
// заградительное требование здесь только отпугнёт.
const PASSWORD_MIN = 8;
const NAME_MAX = 80;

export const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email(ACCOUNT_ERRORS.emailInvalid),
  password: z.string().min(PASSWORD_MIN, ACCOUNT_ERRORS.passwordShort),
  name: z.string().trim().max(NAME_MAX, ACCOUNT_ERRORS.nameLong).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(ACCOUNT_ERRORS.emailInvalid),
  password: z.string().min(1, ACCOUNT_ERRORS.wrong),
});

/*
  Смена пароля в профиле.

  Текущий пароль спрашиваем всегда: без него любой, кто подсел за чужой
  открытый ноутбук, уводит аккаунт одним нажатием. Длину нового проверяет
  уже действие: у сотрудника порог выше, чем у заявителя, а схема про роли
  не знает.
*/
export const passwordChangeSchema = z.object({
  current: z.string().min(1, ACCOUNT_ERRORS.currentWrong),
  password: z.string().min(PASSWORD_MIN, ACCOUNT_ERRORS.passwordShort),
});

/** Порог для сотрудников — тот же, что у скрипта create-admin. */
const STAFF_PASSWORD_MIN = 12;

export const ACCOUNT_LIMITS = { PASSWORD_MIN, STAFF_PASSWORD_MIN, NAME_MAX };
