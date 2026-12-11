import { fixCountryName } from "@/lib/country-name";
import type { ViolationSlug } from "@/lib/i18n";

/*
  Обращение к ML-сервису — тому, что лежит в отдельном репозитории и умеет
  разбирать текст языковой моделью.

  Сайт не ходит в OpenAI напрямую и не хранит ключ от неё. Ключ один и живёт
  в ML-сервисе: так его меняют в одном месте, и так видно, кто и сколько
  потратил. Здесь только HTTP.

  Сервис может быть не поднят — это нормальное состояние, а не поломка.
  Тогда оценку снимает разбор по словам, и в aiSource остаётся "rules".
*/

/** Классы ML-сервиса. Совпадают по смыслу с видами на сайте, но не по имени. */
const CLASS_TO_SLUG: Record<string, ViolationSlug | "unclear"> = {
  hate_speech: "hate-speech",
  disinformation: "disinformation",
  scam: "digital-fraud",
  neutral: "unclear",
};

/**
 * Ответ модели про один вид нарушения.
 *
 * Нужен, чтобы отвечать заявителю на его собственный вопрос: вид он выбирает
 * сам, и на «дезинформацию» надо отвечать про дезинформацию. Общего вердикта
 * для этого мало — он говорит, что модель нашла, а не что она думает о том,
 * о чём спросили.
 */
export type TypeCheck = {
  found: boolean;
  confidence: number;
  explanation: string;
};

/** Статья закона, под которую случай может подпадать. */
export type MlLaw = {
  articleId: string;
  /** Как называть человеку: «ст. 330 УК КР». */
  label: string;
  title: string;
  act: string;
  /** Какие признаки состава модель увидела в тексте. */
  why: string;
  confidence: number;
  /** Состояние сверки самой статьи: пока черновик — наружу не показываем. */
  checked: string;
};

export type MlVerdict = {
  slug: ViolationSlug | "unclear";
  confidence: number;
  /** Направление вражды или подвид дезинформации: lgbt, health, … */
  sublabel: string | null;
  /** Тип акта для языка вражды: insult | discrimination | incitement. */
  act: string | null;
  /** Черновик заголовка случая; окончательный текст пишет проверяющий. */
  headline: string | null;
  /** Человеческое обоснование от модели. */
  explanation: string;
  /**
   * Ответ эксперта заявителю — по-русски и на его вопрос. Пусто, если
   * сервис его не написал; тогда показываем пояснение головы.
   */
  answer: string | null;
  /** Утверждение, которое должен проверить человек. */
  claim: string | null;
  requiresFactCheck: boolean;
  /** Итог проверки по источникам: true | false | unverified. */
  factVerdict: string | null;
  factSummary: string | null;
  sources: string[];
  /** Что именно считало: "llm-hate:gpt-5.6-luna + …". */
  modelVersion: string;
  /** Текст, извлечённый из ссылки или картинки. */
  extractedText: string | null;
  /*
    За что зацепилась модель: цитаты из разбираемого текста с пояснением.
    У мошенничества это markers, у языка вражды — key_words; для нас это одно
    и то же, поэтому здесь они сведены в один список.
  */
  markers: string[];
  /** Статья закона или null. См. MlLaw. */
  law: MlLaw | null;
  /**
   * Рекомендация по терминологии.
   *
   * Появляется, когда в тексте встретилось некорректное слово о людях с
   * инвалидностью. К вердикту отношения не имеет: нейтральный текст с
   * устаревшим словом остаётся нейтральным. Пусто — поводов не нашлось.
   */
  terminology: string | null;
  /*
    Что модель ответила по каждому виду в отдельности.

    Вида нет в списке — значит его не проверяли, и это не то же самое, что
    «не нашли». Сказать «нарушения нет» про то, чего не смотрели, было бы
    неправдой.

    confidence здесь — ВЕРОЯТНОСТЬ НАРУШЕНИЯ этого вида, а не уверенность
    модели в своём ответе. Разница не тонкая: «neutral 0.98» означает «на
    98% уверен, что этого нет», и в старом виде показывалось человеку как
    98% рядом с названием вида — то есть читалось ровно наоборот.
  */
  checks: Partial<Record<ViolationSlug, TypeCheck>>;
};

type ClassifyPayload = {
  content_type: "text" | "url" | "image";
  text?: string;
  url?: string;
  image_base64?: string;
  /** Тип картинки: без него сервис считает всё присланное как jpeg. */
  image_mime?: string;
  context?: string;
  source?: "moderator" | "user" | "auto";
  /** Слова заявителя — по ним пишется только ответ, не вердикт. */
  question?: string;
  /** Вид, который выбрал заявитель. */
  chosen_type?: string;
};

/** Ответ сервиса. Поля перечислены не все — только те, что нам нужны. */
type ClassifyResponse = {
  label: string;
  sublabel: string | null;
  confidence: number;
  act: string | null;
  headline: string | null;
  explanation: string;
  answer?: string | null;
  claim: string | null;
  requires_fact_check: boolean;
  fact_verdict: string | null;
  fact_summary: string | null;
  sources: string[];
  model_version: string;
  extracted_text: string | null;
  terminology?: string | null;
  markers?: string[] | null;
  key_tokens?: string[] | null;
  law?: {
    article_id: string;
    label: string;
    title: string;
    act: string;
    why: string;
    confidence: number;
    checked: string;
  } | null;
  checks?: Record<string, { found: boolean; confidence: number; explanation: string }>;
};

export function mlServiceUrl(): string {
  return (process.env.ML_SERVICE_URL ?? "").replace(/\/$/, "");
}

export function mlEnabled(): boolean {
  return mlServiceUrl().length > 0;
}

/**
 * Спрашивает ML-сервис.
 *
 * Бросает при любой неудаче — вызывающий решает, чем это заменить. Молча
 * возвращать «непонятно» нельзя: тогда сбой сервиса выглядел бы как
 * добросовестный ответ модели.
 */
export async function classify(payload: ClassifyPayload): Promise<MlVerdict> {
  const base = mlServiceUrl();
  if (!base) throw new Error("ML_SERVICE_URL не задан");

  const response = await fetch(`${base}/classify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: "user", ...payload }),
    signal: AbortSignal.timeout(timeoutMs()),
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`ML-сервис ответил ${response.status}`);
  }

  return toVerdict((await response.json()) as ClassifyResponse);
}

/** Куда привёл адрес из QR-кода. */
export type QrDestination = {
  url: string;
  finalUrl: string;
  host: string;
  status: number | null;
  title: string;
  /** Пометки словами: «сокращатель ссылок», «адрес подменяется на …». */
  flags: string[];
};

export type QrCode = {
  text: string;
  /** url | payment | tel | sms | wifi | crypto | text */
  kind: string;
  destination: QrDestination | null;
};

export type QrFinding = {
  codes: QrCode[];
  /** Та же находка словами — её читает проверяющий в панели. */
  summary: string;
};

type QrResponse = {
  codes: {
    text: string;
    kind: string;
    destination: {
      url: string;
      final_url: string;
      host: string;
      status: number | null;
      title: string;
      flags: string[];
    } | null;
  }[];
  summary: string;
};

/**
 * Читает QR-коды со снимка и проходит по ссылке из них.
 *
 * Отдельно от classify: разбор отвечает на вопрос «нарушение ли это», а
 * здесь вопрос другой и нужен в другом месте — в панели у каждого снимка и
 * на странице случая, где снимок с кодом закрывается предупреждением.
 *
 * Переход по ссылке делает сервис, а не браузер и не модель: скрипты не
 * выполняются, адрес проверяется на «не наша внутренняя сеть», читается
 * только начало страницы.
 */
export async function readQr(
  image: { base64: string; mime: string },
  follow = true,
): Promise<QrFinding> {
  const base = mlServiceUrl();
  if (!base) throw new Error("ML_SERVICE_URL не задан");

  const response = await fetch(`${base}/qr`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      image_base64: image.base64,
      image_mime: image.mime,
      follow,
    }),
    // Своя мерка времени: здесь нет ни расшифровки речи, ни скачивания
    // медиа — только чтение кода и короткая цепочка переходов.
    signal: AbortSignal.timeout(qrTimeoutMs()),
    cache: "no-store",
  });

  if (!response.ok) {
    throw new Error(`ML-сервис ответил ${response.status}`);
  }

  const body = (await response.json()) as QrResponse;

  return {
    summary: fixCountryName(body.summary ?? ""),
    codes: (body.codes ?? []).map((code) => ({
      text: code.text,
      kind: code.kind,
      destination: code.destination
        ? {
            url: code.destination.url,
            finalUrl: code.destination.final_url,
            host: code.destination.host,
            status: code.destination.status,
            title: code.destination.title ?? "",
            flags: code.destination.flags ?? [],
          }
        : null,
    })),
  };
}

function qrTimeoutMs(): number {
  const raw = Number(process.env.ML_QR_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 20_000;
}

function toVerdict(body: ClassifyResponse): MlVerdict {
  return {
    slug: CLASS_TO_SLUG[body.label] ?? "unclear",
    confidence: clamp(body.confidence),
    sublabel: body.sublabel,
    act: body.act,
    // Своя проза модели — правим «Киргизию» (src/lib/country-name.ts).
    // Цитаты из поста (markers, claim, extractedText) оставляем как есть.
    headline: fixCountryName(body.headline ?? null),
    explanation: fixCountryName(body.explanation ?? ""),
    answer: body.answer ? fixCountryName(body.answer) : null,
    claim: body.claim,
    requiresFactCheck: Boolean(body.requires_fact_check),
    factVerdict: body.fact_verdict,
    factSummary: fixCountryName(body.fact_summary),
    sources: Array.isArray(body.sources) ? body.sources : [],
    modelVersion: body.model_version ?? "",
    extractedText: body.extracted_text,
    terminology: fixCountryName(body.terminology ?? null),
    // Приметы и слова-драйверы — об одном и том же, но приходят от разных
    // голов. Повторы снимаем: при смене головы одна и та же цитата иногда
    // приезжает в обоих полях.
    markers: [
      ...new Set([...(body.markers ?? []), ...(body.key_tokens ?? [])]),
    ].filter(Boolean),
    law: body.law
      ? {
          articleId: body.law.article_id,
          label: body.law.label,
          title: body.law.title,
          act: body.law.act,
          why: body.law.why ?? "",
          confidence: clamp(body.law.confidence),
          checked: body.law.checked ?? "",
        }
      : null,
    checks: toChecks(body.checks),
  };
}

/** Классы сервиса → виды сайта. Незнакомые молча пропускаем. */
function toChecks(raw: ClassifyResponse["checks"]): MlVerdict["checks"] {
  const checks: MlVerdict["checks"] = {};
  if (!raw) return checks;

  for (const [name, check] of Object.entries(raw)) {
    const slug = CLASS_TO_SLUG[name];
    if (!slug || slug === "unclear") continue;

    checks[slug] = {
      found: Boolean(check.found),
      confidence: clamp(check.confidence),
      explanation: fixCountryName(check.explanation ?? ""),
    };
  }

  return checks;
}

function clamp(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * Ссылку сервис разбирает 20–30 секунд: качает медиа и расшифровывает речь.
 * Поэтому ждём долго — но не бесконечно, иначе человек смотрит на форму,
 * которая ничего не отвечает.
 */
function timeoutMs(): number {
  const raw = Number(process.env.ML_SERVICE_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 45_000;
}
