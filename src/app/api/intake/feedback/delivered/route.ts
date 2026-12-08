import { NextResponse } from "next/server";

import { db } from "@/lib/db";
import { guardIntake } from "@/server/intake-auth";

/** Бот сообщает, какие ответы дошли до людей. JSON: { ids: number[] }. */

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const denied = guardIntake(request);
  if (denied) return denied;

  const body = (await request.json().catch(() => null)) as { ids?: unknown } | null;
  const ids = Array.isArray(body?.ids)
    ? body.ids.map(Number).filter((id) => Number.isInteger(id) && id > 0).slice(0, 100)
    : [];
  if (ids.length) {
    await db.feedback.updateMany({
      where: { id: { in: ids } },
      data: { delivered: true, deliveredAt: new Date() },
    });
  }
  return NextResponse.json({ status: "ok", count: ids.length });
}
