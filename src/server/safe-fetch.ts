import { lookup as systemLookup } from "node:dns/promises";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { pipeline, type Readable } from "node:stream";
import zlib from "node:zlib";

/*
  Запрос по чужому адресу.

  Адреса лент вводят сотрудники, а адреса страниц и картинок приходят
  внутри чужих лент. Обычный fetch сходил бы по любому из них — и в том
  числе на 127.0.0.1, где у нас живут база и сервис разбора, или на адрес
  с ключами у облачного провайдера. Поэтому всё чужое открываем отсюда.

  Проверить имя и отдать его fetch нельзя: fetch спросит DNS второй раз, и
  хозяин домена ответит уже другим адресом. Здесь имя спрашивается один раз,
  проверяются все ответы, и соединение идёт ровно на них — через свой
  lookup. Имя в запросе остаётся прежним, так что Host, SNI и проверка
  сертификата работают как обычно.

  Перенаправления проходим сами: каждый следующий адрес проверяется так же,
  как первый.

  Свои сервисы (ML, Cobalt) сюда не ведём: они как раз внутри.
*/

/** Понятная сотруднику причина, по которой ответа нет. */
export class SafeFetchError extends Error {}

/** Адрес открывать нельзя — в отличие от «сайт сейчас не ответил». */
export class AddressRefused extends SafeFetchError {}

export class BodyTooLarge extends SafeFetchError {}

/** Подмена сети для тестов: местный сервер стоит на 127.0.0.1 и не на 80. */
export type Network = {
  resolve: (host: string) => Promise<string[]>;
  isPublic: (address: string) => boolean;
  ports: Set<number>;
};

export type SafeFetchOptions = {
  headers?: Record<string, string>;
  /** На всё вместе: DNS, перенаправления и чтение тела. */
  timeoutMs: number;
  /**
   * Потолок тела после распаковки. Infinity — только там, где читают
   * потоком и останавливаются сами.
   */
  maxBytes: number;
  network?: Partial<Network>;
};

const MAX_REDIRECTS = 5;

/** Сколько ждать DNS, когда сотрудник добавляет источник. */
const CHECK_TIMEOUT_MS = 5_000;

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** С этими статусами Response не принимает тела. */
const BODILESS = new Set([204, 205, 304]);

// --- Какие адреса считаем внешними -------------------------------------------

const closed4 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // «этот компьютер»
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT; там же служебные адреса части облаков
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, в том числе метаданные облака
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // многоадресные
  ["240.0.0.0", 4], // зарезервированные и широковещательный
] as const) {
  closed4.addSubnet(net, prefix, "ipv4");
}

/*
  В IPv6 идём от обратного: внешние адреса сейчас раздают только из
  2000::/3, и всё прочее — ULA, link-local, многоадресные — отпадает само.
  Внутри него закрываем служебное и туннели, прячущие в себе адрес IPv4.
*/
const open6 = new BlockList();
open6.addSubnet("2000::", 3, "ipv6");

const closed6 = new BlockList();
for (const [net, prefix] of [
  ["2001::", 23], // Teredo, ORCHID и прочее служебное
  ["2001:db8::", 32],
  ["2002::", 16], // 6to4
  ["3ffe::", 16],
  ["3fff::", 20],
] as const) {
  closed6.addSubnet(net, prefix, "ipv6");
}

/** Восемь групп адреса IPv6: у одного адреса десяток записей. */
function groups(address: string): number[] {
  // URL приводит запись к единой: строчные буквы, хвост из точек — в hex.
  const plain = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const [left, right] = plain
    .split("::")
    .map((part) => (part ? part.split(":").map((group) => Number.parseInt(group, 16)) : []));
  if (!right) return left;
  return [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
}

/** Можно ли соединяться с этим IP-адресом. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !closed4.check(address, "ipv4");
  // «fe80::1%eth0» — адрес с именем сетевой карты, наружу такие не ведут.
  if (family !== 6 || address.includes("%")) return false;

  const parts = groups(address);
  const prefix = parts.slice(0, 6).join(":");
  // ::ffff:0:0/96 и 64:ff9b::/96 (NAT64) — это IPv4 в обёртке: судим по нему.
  if (prefix === "0:0:0:0:0:65535" || prefix === `${0x64}:${0xff9b}:0:0:0:0`) {
    const inner = [parts[6] >> 8, parts[6] & 255, parts[7] >> 8, parts[7] & 255].join(".");
    return !closed4.check(inner, "ipv4");
  }
  return open6.check(address, "ipv6") && !closed6.check(address, "ipv6");
}

const internet: Network = {
  resolve: async (host) =>
    (await systemLookup(host, { all: true })).map((item) => item.address),
  isPublic: isPublicAddress,
  ports: new Set([80, 443]),
};

// --- Проверка адреса ---------------------------------------------------------

type Target = { url: URL; addresses: string[] };

/** Разбирает адрес и узнаёт, куда он ведёт. Бросает, если туда нельзя. */
async function inspect(address: string | URL, network: Network): Promise<Target> {
  let url: URL;
  try {
    // Заодно «http://2130706433» и «http://0x7f.1» становятся 127.0.0.1.
    url = new URL(address);
  } catch {
    throw new AddressRefused("адрес записан с ошибкой");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AddressRefused("открываем только адреса http:// и https://");
  }
  if (url.username || url.password) {
    throw new AddressRefused("адрес с логином и паролем внутри не открываем");
  }
  const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
  if (!network.ports.has(port)) {
    throw new AddressRefused(`порт ${port} не открываем, только 80 и 443`);
  }

  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = await network.resolve(host);
    } catch {
      addresses = [];
    }
    if (addresses.length === 0) throw new SafeFetchError(`сайт ${host} не найден`);
  }

  // Каждый, а не хотя бы один: какой из них выберет соединение, не угадать.
  if (!addresses.every(network.isPublic)) {
    throw new AddressRefused(`адрес ${host} ведёт во внутреннюю или служебную сеть, такие не открываем`);
  }
  return { url, addresses };
}

/**
 * Почему этот адрес нельзя сделать источником. null — можно.
 *
 * Молчащий DNS отказом не считаем: он мог споткнуться на минуту, а при
 * обходе адрес всё равно проверится заново.
 */
export async function refusalReason(
  address: string,
  network: Partial<Network> = {},
): Promise<string | null> {
  const clock = deadline(CHECK_TIMEOUT_MS);
  try {
    await clock.race(inspect(address, { ...internet, ...network }));
    return null;
  } catch (error) {
    if (!(error instanceof AddressRefused)) return null;
    return `Источник не принят: ${error.message}`;
  } finally {
    clock.stop();
  }
}

// --- Запрос ------------------------------------------------------------------

/** Общий срок на весь запрос. onExpire обрывает то, что идёт сейчас. */
function deadline(ms: number) {
  const clock = {
    onExpire: (_error: Error): void => {},
    stop: () => clearTimeout(timer),
    race: <T>(work: Promise<T>): Promise<T> => Promise.race([work, expired]),
  };
  let reject: (error: Error) => void;
  const expired = new Promise<never>((_, fail) => (reject = fail));
  // Срок может выйти, когда его уже никто не ждёт, — это не авария.
  expired.catch(() => {});
  const timer = setTimeout(() => {
    const error = new SafeFetchError(`сайт не ответил за ${Math.round(ms / 1000)} с`);
    reject(error);
    clock.onExpire(error);
  }, ms);
  return clock;
}

type Deadline = ReturnType<typeof deadline>;

/** Сетевая ошибка словами. У неё бывает пустой message и только код. */
function explain(error: unknown): Error {
  if (error instanceof SafeFetchError) return error;
  const { code, message } = error as { code?: string; message?: string };
  return new SafeFetchError(`сайт недоступен (${code || message || "обрыв"})`, { cause: error });
}

function open(
  { url, addresses }: Target,
  headers: Record<string, string>,
  clock: Deadline,
): Promise<IncomingMessage> {
  /*
    Отдаём соединению уже проверенные адреса, в DNS оно не ходит. Для
    адреса, записанного цифрами, lookup не зовётся вовсе — но там и
    спрашивать нечего: соединение идёт на те самые цифры, что проверены.
  */
  const pinned: LookupFunction = (_host, options, callback) => {
    const list = addresses.map((address) => ({ address, family: isIP(address) }));
    if (options.all) callback(null, list);
    else callback(null, list[0].address, list[0].family);
  };

  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).request(url, {
      // Без общего агента: он отдал бы готовое соединение, открытое мимо
      // нашей проверки.
      agent: false,
      lookup: pinned,
      headers: {
        Accept: "*/*",
        "Accept-Language": "*",
        ...headers,
        "Accept-Encoding": "gzip, br",
      },
    });
    clock.onExpire = (error) => request.destroy(error);
    // Слушатель остаётся и после ответа: ошибка без слушателя роняет процесс.
    request.on("error", (error) => reject(explain(error)));
    request.on("response", resolve);
    request.end();
  });
}

/** Распаковка — fetch делал её сам. Незнакомое сжатие отдаём как есть. */
function decoded(response: IncomingMessage): Readable {
  const names = (response.headers["content-encoding"] ?? "")
    .toLowerCase()
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name && name !== "identity");
  if (names.length > 3) throw new SafeFetchError("ответ сжат слишком много раз");

  // Оборванный хвост архива прощаем, как прощал fetch: у части сайтов он такой.
  const gentle = { flush: zlib.constants.Z_SYNC_FLUSH, finishFlush: zlib.constants.Z_SYNC_FLUSH };
  const steps = [];
  for (const name of names.reverse()) {
    if (name === "gzip" || name === "x-gzip") steps.push(zlib.createGunzip(gentle));
    else if (name === "deflate") steps.push(zlib.createInflate(gentle));
    else if (name === "br") {
      steps.push(
        zlib.createBrotliDecompress({
          flush: zlib.constants.BROTLI_OPERATION_FLUSH,
          finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH,
        }),
      );
    } else return response;
  }
  if (steps.length === 0) return response;
  // Ошибку увидит тот, кто читает последний поток.
  return pipeline([response, ...steps], () => {}) as unknown as Readable;
}

/** Тело потоком: лишнее не скачиваем, а обрываем на потолке. */
function bodyOf(
  response: IncomingMessage,
  maxBytes: number,
  clock: Deadline,
): ReadableStream<Uint8Array<ArrayBuffer>> {
  const source = decoded(response);
  source.on("error", () => {});
  response.on("error", () => {});

  const close = (error?: Error) => {
    clock.stop();
    source.destroy(error);
    response.destroy();
  };
  clock.onExpire = close;

  const chunks = source[Symbol.asyncIterator]() as AsyncIterator<Buffer<ArrayBuffer>>;
  let size = 0;

  return new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      async pull(controller) {
        try {
          const { done, value } = await chunks.next();
          if (done) {
            close();
            controller.close();
            return;
          }
          // Считаем распакованное: килобайт архива бывает гигабайтом нулей.
          size += value.length;
          if (size > maxBytes) {
            throw new BodyTooLarge(`ответ больше ${Math.round(maxBytes / 1024 / 1024)} МБ`);
          }
          controller.enqueue(value);
        } catch (error) {
          close();
          throw explain(error);
        }
      },
      cancel: () => close(),
    },
    // Не читаем вперёд: тело могут и не попросить.
    { highWaterMark: 0 },
  );
}

/** Адрес перенаправления. Кириллица в нём приходит байтами UTF-8. */
function nextAddress(location: string, from: URL): URL {
  try {
    return new URL(Buffer.from(location, "latin1").toString("utf8"), from);
  } catch {
    throw new SafeFetchError("сайт перенаправил на адрес с ошибкой");
  }
}

/**
 * GET по чужому адресу. Отдаёт обычный Response, как fetch.
 *
 * Бросает AddressRefused, если адрес — или любой из тех, куда с него
 * перенаправили, — ведёт не наружу. Превышение размера и вышедший срок
 * бросает и чтение тела.
 */
export async function safeFetch(address: string, options: SafeFetchOptions): Promise<Response> {
  const network = { ...internet, ...options.network };
  const clock = deadline(options.timeoutMs);

  try {
    let next: string | URL = address;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const target = await clock.race(inspect(next, network));
      const response = await clock.race(open(target, options.headers ?? {}, clock));
      const status = response.statusCode ?? 0;

      if (REDIRECTS.has(status) && response.headers.location) {
        response.on("error", () => {});
        response.destroy();
        next = nextAddress(response.headers.location, target.url);
        continue;
      }

      const headers = new Headers();
      for (const [name, values] of Object.entries(response.headersDistinct)) {
        for (const value of values ?? []) headers.append(name, value);
      }
      if (status < 200 || status > 599) {
        response.destroy();
        throw new SafeFetchError(`сайт ответил непонятным кодом ${status}`);
      }
      if (BODILESS.has(status)) {
        response.destroy();
        clock.stop();
        return new Response(null, { status, headers });
      }
      return new Response(bodyOf(response, options.maxBytes, clock), { status, headers });
    }
    throw new SafeFetchError(`больше ${MAX_REDIRECTS} перенаправлений подряд`);
  } catch (error) {
    clock.stop();
    throw error;
  }
}
