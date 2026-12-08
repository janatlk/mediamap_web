import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

/*
  Замок для служебных адресов, по которым ходит Telegram-бот
  (/api/intake/*). Тот же, что у приёма сообщений о нарушениях:
    * без BOT_INTAKE_SECRET в окружении адреса нет вовсе — 404;
    * запрос несёт этот секрет в Authorization;
    * запрос пришёл с самой машины (снаружи путь ещё и закрыт в Caddyfile).
*/

/** Сравнение без утечки по времени. Отпечатки — чтобы длины совпадали всегда. */
function sameSecret(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function fromThisMachine(request: Request): boolean {
  const first = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  return LOOPBACK.has(first);
}

/** null — можно; иначе готовый ответ с отказом. */
export function guardIntake(request: Request): NextResponse | null {
  const secret = process.env.BOT_INTAKE_SECRET ?? "";
  if (!secret || !fromThisMachine(request)) {
    return NextResponse.json({ status: "error", error: "notFound" }, { status: 404 });
  }
  const auth = request.headers.get("authorization") ?? "";
  const given = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
  if (!sameSecret(given, secret)) {
    return NextResponse.json({ status: "error", error: "unauthorized" }, { status: 401 });
  }
  return null;
}
