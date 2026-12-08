import { NextResponse } from "next/server";

import { db } from "@/lib/db";
import { guardIntake } from "@/server/intake-auth";

/** Ответы команды, которые бот ещё не доставил. Бот опрашивает раз в полминуты. */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const denied = guardIntake(request);
  if (denied) return denied;

  const rows = await db.feedback.findMany({
    where: { delivered: false, reply: { not: null } },
    select: { id: true, replyTo: true, reply: true, lang: true },
    orderBy: { repliedAt: "asc" },
    take: 50,
  });
  return NextResponse.json({ status: "ok", items: rows });
}
