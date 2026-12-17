/*
  Разбор публичной ленты канала Telegram: страница t.me/s/<канал>.

  Это открытая веб-версия канала, которую Telegram сам отдаёт всем, без
  входа, — её же открывают из поисковиков. Учётная запись и ключи API для
  неё не нужны, поэтому сбор по списку каналов работает уже сейчас.

  Чего она не даёт: комментариев (они живут в группе обсуждения и видны
  только через API) и поиска по всему Telegram. Это придёт с учётной
  записью проекта — см. план парсинга.
*/

import { parse } from "node-html-parser";

export type TelegramPost = {
  /** Номер сообщения в канале. */
  id: number;
  channel: string;
  url: string;
  text: string;
  publishedAt: Date | null;
  views: number | null;
  /** Есть ли в сообщении фото или видео. Сами файлы не храним. */
  media: "photo" | "video" | null;
  /** Переслано из другого канала — его имя. */
  forwardedFrom: string | null;
};

/** «1.2K» → 1200. Telegram сокращает числа просмотров. */
export function parseViews(raw: string | undefined): number | null {
  if (!raw) return null;
  const match = /^([\d.,]+)\s*([KM]?)$/i.exec(raw.trim());
  if (!match) return null;
  const base = Number.parseFloat(match[1].replace(",", "."));
  const scale = match[2].toUpperCase() === "M" ? 1_000_000 : match[2].toUpperCase() === "K" ? 1_000 : 1;
  return Number.isFinite(base) ? Math.round(base * scale) : null;
}

/** Текст сообщения: переносы строк сохраняем, разметку снимаем. */
function textOf(html: string): string {
  return parse(html.replace(/<br\s*\/?>/gi, "\n")).textContent.trim();
}

export function parseChannelPage(html: string): TelegramPost[] {
  const root = parse(html);
  const posts: TelegramPost[] = [];

  for (const node of root.querySelectorAll(".tgme_widget_message")) {
    const ref = node.getAttribute("data-post");
    if (!ref || !ref.includes("/")) continue;

    const [channel, idText] = ref.split("/");
    const id = Number.parseInt(idText, 10);
    if (!Number.isFinite(id)) continue;

    const body = node.querySelector(".tgme_widget_message_text");
    const time = node.querySelector("time")?.getAttribute("datetime");
    const when = time ? new Date(time) : null;

    const media = node.querySelector(".tgme_widget_message_video_player, .tgme_widget_message_roundvideo")
      ? "video"
      : node.querySelector(".tgme_widget_message_photo_wrap")
        ? "photo"
        : null;

    posts.push({
      id,
      channel,
      url: `https://t.me/${channel}/${id}`,
      text: body ? textOf(body.innerHTML) : "",
      publishedAt: when && !Number.isNaN(when.getTime()) ? when : null,
      views: parseViews(node.querySelector(".tgme_widget_message_views")?.textContent),
      media,
      forwardedFrom:
        node.querySelector(".tgme_widget_message_forwarded_from_name")?.textContent.trim() || null,
    });
  }

  return posts.sort((a, b) => a.id - b.id);
}

/** Имя канала из того, что ввёл человек: @name, t.me/name, https://t.me/s/name. */
export function channelName(input: string): string | null {
  const cleaned = input
    .trim()
    .replace(/^@/, "")
    .replace(/^https?:\/\//, "")
    .replace(/^(www\.)?t\.me\/(s\/)?/, "")
    .split(/[/?#]/)[0];
  return /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(cleaned) ? cleaned : null;
}
