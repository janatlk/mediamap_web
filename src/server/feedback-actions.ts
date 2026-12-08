"use server";

import { revalidatePath } from "next/cache";

import { db } from "@/lib/db";
import { requireStaff } from "@/lib/guard";

/*
  Ответ на обращение из Telegram-бота. Отправляет его не панель, а бот:
  он забирает неотправленные ответы раз в полминуты (api/intake/feedback/
  outbox). Поэтому здесь ответ только записывается и помечается «не
  доставлен» — даже если его правят повторно.
*/
export async function replyFeedback(form: FormData): Promise<void> {
  const user = await requireStaff();
  const id = Number(form.get("id"));
  const reply = String(form.get("reply") ?? "").trim().slice(0, 3500);
  if (!id || !reply) return;

  await db.feedback.update({
    where: { id },
    data: { reply, repliedAt: new Date(), repliedById: user.id, delivered: false, deliveredAt: null },
  });
  revalidatePath("/admin/feedback");
}
