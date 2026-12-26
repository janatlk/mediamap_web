import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import zlib from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  AddressRefused,
  BodyTooLarge,
  isPublicAddress,
  refusalReason,
  safeFetch,
  type Network,
} from "@/server/safe-fetch";

/*
  Сервер настоящий, но местный, а местные адреса как раз и запрещены.
  Поэтому «внешним» в тестах объявлен ровно один — 127.0.0.1, — а внутренними
  остаются все прочие, включая 127.0.0.2.
*/

const MB = 1024 * 1024;

let server: http.Server;
let port = 0;
let handler: (request: IncomingMessage, response: ServerResponse) => void;
let seen: { url: string; host: string }[] = [];

beforeAll(async () => {
  server = http.createServer((request, response) => {
    seen.push({ url: request.url ?? "", host: request.headers.host ?? "" });
    handler(request, response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  seen = [];
  handler = (_request, response) => response.end("ok");
});

const DNS: Record<string, string[]> = {
  "site.kg": ["127.0.0.1"],
  "inner.kg": ["10.0.0.5"],
  "mixed.kg": ["127.0.0.1", "10.0.0.5"],
};

const network = (more: Partial<Network> = {}): Partial<Network> => ({
  resolve: async (host) => DNS[host] ?? [],
  isPublic: (address) => address === "127.0.0.1" || isPublicAddress(address),
  ports: new Set([port]),
  ...more,
});

const get = (path: string, more: Partial<Parameters<typeof safeFetch>[1]> = {}) =>
  safeFetch(path.startsWith("/") ? `http://site.kg:${port}${path}` : path, {
    timeoutMs: 5000,
    maxBytes: MB,
    network: network(),
    ...more,
  });

describe("isPublicAddress", () => {
  it.each([
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "127.9.9.9", "169.254.169.254",
    "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.168.1.1", "198.18.0.1", "224.0.0.1",
    "240.0.0.1", "255.255.255.255",
    "::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "fe80::1%eth0", "fec0::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:a00:1", "0:0:0:0:0:ffff:192.168.0.1", "::127.0.0.1",
    "64:ff9b::10.0.0.1", "64:ff9b::7f00:1", "64:ff9b:1::1", "2002:7f00:1::", "2001::1",
    "2001:db8::1", "не адрес", "",
  ])("%s — внутренний", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    "8.8.8.8", "100.63.255.255", "100.128.0.1", "172.15.0.1", "172.32.0.1", "192.167.1.1",
    "2606:4700:4700::1111", "2001:67c:4e8:f004::9", "2a00:1450:4010::8a", "::ffff:8.8.8.8", "64:ff9b::8.8.8.8",
  ])("%s — внешний", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });
});

describe("refusalReason", () => {
  it.each([
    "http://127.0.0.1/", "http://127.1/", "http://2130706433/", "http://0x7f.0.0.1/",
    "http://0177.0.0.1/", "http://127.0.0.1./", "http://[::1]/", "http://[::ffff:127.0.0.1]/",
    "http://169.254.169.254/latest/meta-data/",
  ])("%s не принимает и объясняет по-русски", async (url) => {
    expect(await refusalReason(url)).toMatch(/^Источник не принят: .*внутреннюю или служебную сеть/);
  });

  it("не принимает чужой протокол, порт и логин в адресе", async () => {
    expect(await refusalReason("file:///etc/passwd")).toContain("http://");
    expect(await refusalReason("http://8.8.8.8:6379/")).toContain("порт 6379");
    expect(await refusalReason("http://user:pass@8.8.8.8/")).toContain("логином");
  });

  it("имя проверяет по всем его адресам", async () => {
    const reason = (host: string) => refusalReason(`http://${host}:${port}/`, network());
    expect(await reason("inner.kg")).toContain("inner.kg");
    expect(await reason("mixed.kg")).toContain("mixed.kg");
    expect(await reason("site.kg")).toBeNull();
  });

  it("молчащий DNS — не отказ: проверим при обходе", async () => {
    expect(await refusalReason(`http://unknown.kg:${port}/`, network())).toBeNull();
  });
});

describe("safeFetch", () => {
  it("отдаёт ответ и сохраняет имя сайта в Host", async () => {
    handler = (_request, response) => {
      response.writeHead(200, { "Content-Type": "text/xml; charset=utf-8" });
      response.end("Привет");
    };
    const response = await get("/rss?a=1");
    expect(response.ok).toBe(true);
    expect(response.headers.get("content-type")).toBe("text/xml; charset=utf-8");
    expect(await response.text()).toBe("Привет");
    expect(seen).toEqual([{ url: "/rss?a=1", host: `site.kg:${port}` }]);
  });

  it("код ошибки — ответ, а не исключение", async () => {
    handler = (_request, response) => response.writeHead(503).end("нет");
    const response = await get("/");
    expect([response.ok, response.status]).toEqual([false, 503]);
    await response.body?.cancel();
  });

  it("внутренний адрес не открывает вовсе", async () => {
    await expect(get(`http://inner.kg:${port}/`)).rejects.toThrow(AddressRefused);
    await expect(get(`http://mixed.kg:${port}/`)).rejects.toThrow(AddressRefused);
    await expect(get(`http://127.0.0.2:${port}/`)).rejects.toThrow(AddressRefused);
    expect(seen).toEqual([]);
  });

  it("соединяется с проверенным адресом, даже если DNS передумал", async () => {
    const answers = [["127.0.0.1"], ["127.0.0.2"]];
    let asked = 0;
    const rebinding = network({ resolve: async () => answers[Math.min(asked++, 1)] });

    expect(await (await get("/", { network: rebinding })).text()).toBe("ok");
    expect(asked).toBe(1);
    // Второй запрос проверяет заново, а не едет на прежнем соединении.
    await expect(get("/", { network: rebinding })).rejects.toThrow(AddressRefused);
    expect(seen).toHaveLength(1);
  });

  it("проходит перенаправления, в том числе относительные и с кириллицей", async () => {
    handler = (request, response) => {
      if (request.url === "/a") response.writeHead(301, { Location: "/b" }).end();
      else if (request.url === "/b") {
        const location = Buffer.from("/лента").toString("latin1");
        response.writeHead(302, { Location: location }).end();
      } else response.end("дошли");
    };
    expect(await (await get("/a")).text()).toBe("дошли");
    expect(seen.map((item) => item.url)).toEqual(["/a", "/b", encodeURI("/лента")]);
  });

  it.each(["http://127.0.0.2:PORT/", "http://inner.kg:PORT/", "http://site.kg:22/", "file:///etc/passwd"])(
    "перенаправление на %s останавливает",
    async (location) => {
      handler = (_request, response) =>
        response.writeHead(302, { Location: location.replace("PORT", String(port)) }).end();
      await expect(get("/")).rejects.toThrow(AddressRefused);
      expect(seen).toHaveLength(1);
    },
  );

  it("по кругу не ходит", async () => {
    handler = (_request, response) => response.writeHead(302, { Location: "/" }).end();
    await expect(get("/")).rejects.toThrow("перенаправлений");
    expect(seen).toHaveLength(6);
  });

  it.each([
    ["gzip", zlib.gzipSync],
    ["br", zlib.brotliCompressSync],
    ["deflate", zlib.deflateSync],
  ] as const)("распаковывает %s", async (encoding, pack) => {
    handler = (_request, response) =>
      response.writeHead(200, { "Content-Encoding": encoding }).end(pack("Лента ".repeat(5000)));
    expect(await (await get("/")).text()).toBe("Лента ".repeat(5000));
  });

  it("потолок считает по распакованному", async () => {
    const bomb = zlib.gzipSync(Buffer.alloc(20 * MB));
    expect(bomb.length).toBeLessThan(MB);
    handler = (_request, response) =>
      response.writeHead(200, { "Content-Encoding": "gzip" }).end(bomb);
    await expect((await get("/")).arrayBuffer()).rejects.toThrow(BodyTooLarge);
  });

  it("бесконечный ответ обрывает на потолке, а не докачивает", async () => {
    let closed: () => void;
    const hungUp = new Promise<void>((done) => (closed = done));
    handler = (_request, response) => {
      const timer = setInterval(() => response.write(Buffer.alloc(256 * 1024)), 1);
      response.on("close", () => {
        clearInterval(timer);
        closed();
      });
    };
    await expect((await get("/")).arrayBuffer()).rejects.toThrow("ответ больше 1 МБ");
    await hungUp;
  });

  it("срок действует и до ответа, и посреди тела", async () => {
    handler = () => {};
    await expect(get("/", { timeoutMs: 200 })).rejects.toThrow("не ответил");

    handler = (_request, response) => {
      response.write("начало");
    };
    const response = await get("/", { timeoutMs: 200 });
    await expect(response.text()).rejects.toThrow("не ответил");

    const silent = network({ resolve: () => new Promise(() => {}) });
    await expect(get("/", { timeoutMs: 200, network: silent })).rejects.toThrow("не ответил");
  });

  it("о недоступном сайте говорит по-русски", async () => {
    await expect(get(`http://unknown.kg:${port}/`)).rejects.toThrow("сайт unknown.kg не найден");
    handler = (request) => request.socket.destroy();
    await expect(get("/")).rejects.toThrow("сайт недоступен (ECONNRESET)");
  });
});
