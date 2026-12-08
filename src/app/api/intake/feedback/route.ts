import { NextResponse } from "next/server";

import { db } from "@/lib/db";
import { guardIntake } from "@/server/intake-auth";

/*
  Приём обращения «Написать нам» от Telegram-бота.

  JSON: { lang, text, replyTo }. replyTo — зашифрованный адрес чата, ключ
  от него только у бота (см. схему Feedback). Длину текста ограничиваем:
  это вопрос команде, а не загрузка документа.
*/

export const dynamic = "force-dynamic";

const MAX_TEXT = 4000;

export async function POST(request: Request) {
  const denied = guardIntake(request);
  if (denied) return denied;

  const body = (await request.json().catch(() => null)) as
    | { lang?: string; text?: string; replyTo?: string }
    | null;
  const text = String(body?.text ?? "").trim();
  const replyTo = String(body?.replyTo ?? "").trim();
  if (!text || !replyTo || replyTo.length > 300) {
    return NextResponse.json({ status: "error", error: "bad" }, { status: 400 });
  }

  const lang = body?.lang === "ky" ? "ky" : "ru";
  const row = await db.feedback.create({
    data: { lang, text: text.slice(0, MAX_TEXT), replyTo },
  });
  return NextResponse.json({ status: "ok", id: row.id });
}
