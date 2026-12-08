import { db } from "@/lib/db";
import { formatDate } from "@/lib/format";
import { requireStaff } from "@/lib/guard";
import { STAFF_LANG } from "@/lib/i18n";
import { replyFeedback } from "@/server/feedback-actions";

export const metadata = { title: "Обратная связь" };
export const dynamic = "force-dynamic";

/*
  Вопросы из Telegram-бота («Написать нам»).

  Кто написал — неизвестно и узнать нельзя: бот не передаёт ни имени, ни
  номера чата. Ответ уходит человеку в тот же чат в течение минуты после
  сохранения — его доставляет бот.
*/

const LANG_NAME: Record<string, string> = { ru: "по-русски", ky: "по-кыргызски" };

export default async function FeedbackPage() {
  await requireStaff();
  const rows = await db.feedback.findMany({
    orderBy: [{ createdAt: "desc" }],
    take: 200,
  });
  const waiting = rows.filter((row) => !row.reply);
  const answered = rows.filter((row) => row.reply);

  const card = (row: (typeof rows)[number]) => (
    <article key={row.id}>
      <header>
        <span className={`badge ${row.reply ? "approved" : "pending"}`}>
          {row.reply ? (row.delivered ? "ответ доставлен" : "ответ ждёт доставки") : "ждёт ответа"}
        </span>{" "}
        <span className="id">№ {row.id}</span>{" "}
        <span className="note">
          {formatDate(row.createdAt, STAFF_LANG)} · пишет {LANG_NAME[row.lang] ?? row.lang}
        </span>
      </header>
      <p style={{ whiteSpace: "pre-wrap" }}>{row.text}</p>
      <form action={replyFeedback}>
        <input type="hidden" name="id" value={row.id} />
        <label htmlFor={`reply-${row.id}`}>{row.reply ? "Ответ (можно поправить и отправить заново)" : "Ответ"}</label>
        <br />
        <textarea
          id={`reply-${row.id}`}
          name="reply"
          rows={3}
          cols={70}
          required
          maxLength={3500}
          defaultValue={row.reply ?? ""}
          placeholder={row.lang === "ky" ? "Жооп — человек писал по-кыргызски" : "Ответ — придёт человеку в Telegram от имени бота MediaMap"}
        />
        <div className="actions">
          <button type="submit" className="primary">
            {row.reply ? "Отправить исправленный ответ" : "Ответить"}
          </button>
        </div>
      </form>
    </article>
  );

  return (
    <>
      <h1>Обратная связь</h1>
      <p className="note">
        Вопросы, которые люди пишут Telegram-боту через «Написать нам». Кто
        написал — неизвестно: бот не передаёт ни имени, ни номера. Ответ
        придёт человеку в тот же чат от имени бота в течение минуты.
      </p>

      <h2>Ждут ответа ({waiting.length})</h2>
      {waiting.length ? waiting.map(card) : <p className="note">Новых вопросов нет.</p>}

      {answered.length ? (
        <>
          <h2>С ответом ({answered.length})</h2>
          {answered.map(card)}
        </>
      ) : null}
    </>
  );
}
