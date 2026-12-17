import { parseFeed } from "@/server/news-collect";
import { parseChannelPage } from "@/lib/collect/telegram-parse";

/*
  Источники сбора. Каждый отдаёт записи одного вида — Fetched, — и дальше
  с ними работает общий обход (run.ts), не зная, откуда они пришли.

  Правило одно на всех: только официальные и открытые пути. Лента сайта —
  RSS. Telegram — публичная веб-версия канала t.me/s/. YouTube — Data API с
  ключом проекта. Ничего в обход входа и ограничений площадок.

  Сами фото и видео не храним (решение проекта): у записи отмечается только,
  что медиа было, и остаётся ссылка на оригинал.
*/

export type Fetched = {
  externalId: string;
  contentType: "post" | "comment" | "article" | "video" | "repost";
  url: string;
  publishedAt: Date | null;
  text: string;
  authorLabel: string | null;
  metrics: Record<string, number> | null;
  media: string | null;
  children: Fetched[];
};

export type SourceInput = {
  platform: string;
  name: string;
  handle: string;
  cursor: string | null;
};

export type SourceResult = { items: Fetched[]; cursor: string | null; note?: string };

const UA = "MediaMapBot/1.0 (+https://mediamap.kg)";
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 5 * 1024 * 1024;

async function getText(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: "follow",
  });
  if (!response.ok) throw new Error(`ответ ${response.status}`);
  const body = await response.arrayBuffer();
  if (body.byteLength > MAX_BYTES) throw new Error("ответ больше 5 МБ");
  return new TextDecoder("utf-8").decode(body);
}

// --- Лента сайта -------------------------------------------------------------

async function rss(source: SourceInput): Promise<SourceResult> {
  const items = parseFeed(await getText(source.handle));
  return {
    cursor: null,
    items: items.map((item) => ({
      externalId: item.guid,
      contentType: "article",
      url: item.link,
      publishedAt: item.publishedAt,
      // Заголовок и лид вместе: по одному заголовку тему часто не понять.
      text: item.snippet ? `${item.title}\n\n${item.snippet}` : item.title,
      authorLabel: source.name,
      metrics: null,
      media: item.image ? "photo" : null,
      children: [],
    })),
  };
}

// --- Telegram ----------------------------------------------------------------

/** Сколько страниц ленты листаем назад за один обход. На странице ~20 постов. */
const TELEGRAM_PAGES = 5;
/** Пауза между страницами — не стучимся к Telegram очередью. */
const TELEGRAM_PAUSE_MS = 1500;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function telegram(source: SourceInput): Promise<SourceResult> {
  const seenBefore = source.cursor ? Number.parseInt(source.cursor, 10) : 0;
  const collected = new Map<number, Fetched>();
  let before: number | null = null;
  let newest = seenBefore;

  for (let page = 0; page < TELEGRAM_PAGES; page += 1) {
    const url = `https://t.me/s/${source.handle}${before ? `?before=${before}` : ""}`;
    const posts = parseChannelPage(await getText(url));
    if (posts.length === 0) break;

    for (const post of posts) {
      newest = Math.max(newest, post.id);
      if (post.id <= seenBefore || !post.text) continue;
      collected.set(post.id, {
        externalId: String(post.id),
        contentType: post.forwardedFrom ? "repost" : "post",
        url: post.url,
        publishedAt: post.publishedAt,
        text: post.text,
        // Публичный канал — это издание или публичное лицо, его называем.
        authorLabel: post.forwardedFrom ?? source.name,
        metrics: post.views === null ? null : { views: post.views },
        media: post.media,
        children: [],
      });
    }

    const oldest = posts[0].id;
    // Дошли до уже собранного — дальше листать незачем.
    if (oldest <= seenBefore) break;
    before = oldest;
    await sleep(TELEGRAM_PAUSE_MS);
  }

  return {
    items: [...collected.values()],
    cursor: newest ? String(newest) : source.cursor,
    note: "без комментариев: они доступны только через API с учётной записью проекта",
  };
}

// --- YouTube -----------------------------------------------------------------

const YT = "https://www.googleapis.com/youtube/v3";
/** Комментарии берём у первых роликов: каждый ролик — отдельный запрос. */
const YT_VIDEOS_WITH_COMMENTS = 10;
const YT_COMMENTS_PER_VIDEO = 50;

type YtSearch = {
  items?: {
    id?: { videoId?: string };
    snippet?: { title?: string; description?: string; publishedAt?: string; channelTitle?: string };
  }[];
};

type YtComments = {
  items?: {
    id: string;
    snippet?: {
      topLevelComment?: {
        snippet?: { textOriginal?: string; publishedAt?: string; likeCount?: number };
      };
      totalReplyCount?: number;
    };
  }[];
};

async function ytGet<T>(path: string, params: Record<string, string>): Promise<T> {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) throw new Error("нет ключа YOUTUBE_API_KEY в настройках сайта");
  const query = new URLSearchParams({ ...params, key });
  const response = await fetch(`${YT}/${path}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) {
    // Чаще всего это квота: 10 000 единиц в сутки, поиск стоит 100.
    throw new Error(`YouTube ответил ${response.status}${response.status === 403 ? " (квота или ключ)" : ""}`);
  }
  return (await response.json()) as T;
}

async function ytComments(videoId: string): Promise<Fetched[]> {
  try {
    const data = await ytGet<YtComments>("commentThreads", {
      part: "snippet",
      videoId,
      maxResults: String(YT_COMMENTS_PER_VIDEO),
      textFormat: "plainText",
      order: "relevance",
    });
    return (data.items ?? []).flatMap((thread) => {
      const top = thread.snippet?.topLevelComment?.snippet;
      if (!top?.textOriginal) return [];
      return [{
        externalId: `c:${thread.id}`,
        contentType: "comment" as const,
        url: `https://www.youtube.com/watch?v=${videoId}&lc=${thread.id}`,
        publishedAt: top.publishedAt ? new Date(top.publishedAt) : null,
        text: top.textOriginal,
        // Комментаторы — частные лица: имён не храним.
        authorLabel: null,
        metrics: { likes: top.likeCount ?? 0, replies: thread.snippet?.totalReplyCount ?? 0 },
        media: null,
        children: [],
      }];
    });
  } catch {
    // У ролика закрыты комментарии — это ответ 403, и он не повод ронять обход.
    return [];
  }
}

async function youtube(source: SourceInput, terms: string[], since: Date | null): Promise<SourceResult> {
  const params: Record<string, string> = {
    part: "snippet",
    type: "video",
    maxResults: "25",
    order: "date",
  };
  if (since) params.publishedAfter = since.toISOString();

  if (source.platform === "youtube_channel") {
    params.channelId = source.handle;
  } else {
    if (terms.length === 0) return { items: [], cursor: null, note: "у проекта нет запросов — искать нечего" };
    // ИЛИ между словами запросов: точный отбор сделаем у себя.
    params.q = terms.slice(0, 10).join(" | ");
    params.regionCode = "KG";
  }

  const found = await ytGet<YtSearch>("search", params);
  const videos = (found.items ?? []).filter((item) => item.id?.videoId);

  const items: Fetched[] = [];
  for (const [index, video] of videos.entries()) {
    const id = video.id!.videoId!;
    const snippet = video.snippet ?? {};
    items.push({
      externalId: id,
      contentType: "video",
      url: `https://www.youtube.com/watch?v=${id}`,
      publishedAt: snippet.publishedAt ? new Date(snippet.publishedAt) : null,
      text: [snippet.title, snippet.description].filter(Boolean).join("\n\n"),
      authorLabel: snippet.channelTitle ?? null,
      metrics: null,
      media: "video",
      children: index < YT_VIDEOS_WITH_COMMENTS ? await ytComments(id) : [],
    });
  }

  return { items, cursor: null };
}

// --- Выбор -------------------------------------------------------------------

export const PLATFORMS = {
  rss: "Лента сайта (RSS)",
  telegram: "Telegram-канал",
  youtube_channel: "YouTube-канал",
  youtube_search: "Поиск YouTube",
} as const;

export type Platform = keyof typeof PLATFORMS;

export function fetchSource(
  source: SourceInput,
  context: { terms: string[]; since: Date | null },
): Promise<SourceResult> {
  switch (source.platform) {
    case "rss":
      return rss(source);
    case "telegram":
      return telegram(source);
    case "youtube_channel":
    case "youtube_search":
      return youtube(source, context.terms, context.since);
    default:
      throw new Error(`неизвестная площадка: ${source.platform}`);
  }
}
