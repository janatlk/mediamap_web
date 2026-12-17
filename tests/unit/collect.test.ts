import { describe, expect, it } from "vitest";

import { distance, fingerprint, nearDuplicate, similarity, simhash } from "@/lib/collect/dedupe";
import { detectLanguage } from "@/lib/collect/language";
import { normalize } from "@/lib/collect/normalize";
import { matches, parseQuery, positiveTerms, QueryError } from "@/lib/collect/query";
import { channelName, parseChannelPage, parseViews } from "@/lib/collect/telegram-parse";

describe("нормализация", () => {
  it("латиница и нули внутри кириллического слова становятся кириллицей", () => {
    expect(normalize("СP0ЧН0! Вaш аккаунт")).toBe("срочно! ваш аккаунт");
  });

  it("латинские слова не трогает", () => {
    expect(normalize("Telegram Premium")).toBe("telegram premium");
  });

  it("ң, ө, ү сводятся к н, о, у — оба написания находят друг друга", () => {
    expect(normalize("Өкмөт үчүн")).toBe(normalize("Окмот учун"));
  });

  it("снимает невидимые символы и лишние пробелы", () => {
    expect(normalize("  ба​нк   ")).toBe("банк");
  });
});

describe("язык", () => {
  it("кыргызский по буквам и словам", () => {
    expect(detectLanguage("Бул маселе боюнча өкмөт эмне кылып жатат, түшүнбөйм").language).toBe("ky");
  });

  it("русский", () => {
    expect(detectLanguage("Это не то, что нам обещали, и все это знают").language).toBe("ru");
  });

  it("смешанный", () => {
    expect(detectLanguage("Бул кандай болот, это вообще не нормально и мен түшүнбөйм").language).toBe("mixed");
  });

  it("без кириллицы — неизвестно", () => {
    expect(detectLanguage("ok 👍").language).toBe("unknown");
  });

  it("короткий текст получает низкую уверенность", () => {
    const short = detectLanguage("жок");
    const long = detectLanguage("Бул маселе боюнча өкмөт эмне кылып жатат, мен түшүнбөйм, бул жаман");
    expect(short.confidence).toBeLessThan(long.confidence);
  });
});

describe("запросы", () => {
  const hit = (query: string, text: string, wordForms = false) =>
    matches(parseQuery(query), text, { wordForms });

  it("слово целиком, а не внутри другого", () => {
    expect(hit("сми", "Новость в СМИ")).toBe(true);
    expect(hit("сми", "космической академии")).toBe(false);
  });

  it("без связки подразумевается И", () => {
    expect(hit("банк код", "Банк просит код")).toBe(true);
    expect(hit("банк код", "Банк просит пароль")).toBe(false);
  });

  it("ИЛИ, НЕ, минус и скобки", () => {
    expect(hit("(банк ИЛИ карта) НЕ реклама", "Ваша карта заблокирована")).toBe(true);
    expect(hit("(банк OR карта) -реклама", "Реклама банка")).toBe(false);
  });

  it("точная фраза", () => {
    expect(hit('"код из смс"', "Назовите код из СМС")).toBe(true);
    expect(hit('"код из смс"', "смс и код")).toBe(false);
  });

  it("звёздочка и флаг словоформ", () => {
    expect(hit("мошенничеств*", "Это мошенничеству подобно")).toBe(true);
    expect(hit("мошенничество", "признаки мошенничества")).toBe(false);
    expect(hit("мошенничество", "признаки мошенничества", true)).toBe(true);
  });

  it("кыргызские варианты написания", () => {
    expect(hit("өкмөт", "Окмот жаңы мыйзам кабыл алды")).toBe(true);
  });

  it("хештег", () => {
    expect(hit("#выборы", "Сегодня #Выборы2026")).toBe(false);
    expect(hit("#выборы", "Голосуем! #выборы")).toBe(true);
  });

  it("регулярное выражение по исходному тексту", () => {
    expect(hit("/\\d{4}\\s?\\d{2}\\*{2}/", "Карта 4177 49** **** 2210")).toBe(true);
  });

  it("понятные ошибки", () => {
    expect(() => parseQuery('"не закрыта')).toThrow(QueryError);
    expect(() => parseQuery("(банк")).toThrow(QueryError);
    expect(() => parseQuery("/[/")).toThrow(QueryError);
    expect(() => parseQuery("")).toThrow(QueryError);
  });

  it("площадке уходят только положительные слова", () => {
    expect(positiveTerms(parseQuery('банк "код из смс" -реклама /x+/'))).toEqual([
      "банк",
      '"код из смс"',
    ]);
  });
});

describe("повторы", () => {
  it("рассылки с разными суммами — один отпечаток", () => {
    expect(fingerprint("Переведите 5000 сом на карту 4177 4901!")).toBe(
      fingerprint("переведите 30 000 сом на карту 4400 1122"),
    );
  });

  it("перепечатка с мелкой правкой — почти дубль, похожая по складу заметка — нет", () => {
    const base =
      "В Бишкеке задержали группу мошенников, которые от имени банка выманивали коды из СМС у пенсионеров и переводили деньги на свои счета";
    const item = (text: string) => ({ text, simhash: simhash(text) });

    expect(nearDuplicate(item(base), item(`${base}. Подробности уточняются`))).toBe(true);
    expect(
      nearDuplicate(
        item(base),
        item(
          "В Оше задержали группу мошенников, которые от имени полиции выманивали деньги у студентов и переводили их на карты",
        ),
      ),
    ).toBe(false);
    expect(similarity(base, base)).toBe(1);
    expect(distance(simhash(base), simhash(base))).toBe(0);
  });
});

describe("Telegram", () => {
  const PAGE = `
    <div class="tgme_widget_message" data-post="kloop_test/120">
      <div class="tgme_widget_message_forwarded_from_name">Другой канал</div>
      <a class="tgme_widget_message_photo_wrap"></a>
      <div class="tgme_widget_message_text">Первая строка<br/>Вторая &amp; третья</div>
      <span class="tgme_widget_message_views">1.2K</span>
      <time datetime="2026-12-16T10:00:00+00:00"></time>
    </div>
    <div class="tgme_widget_message" data-post="kloop_test/119">
      <div class="tgme_widget_message_text">Раньше</div>
      <time datetime="2026-12-15T10:00:00+00:00"></time>
    </div>`;

  it("разбирает сообщения по порядку, с текстом, датой, просмотрами и медиа", () => {
    const posts = parseChannelPage(PAGE);

    expect(posts.map((post) => post.id)).toEqual([119, 120]);
    const last = posts[1];
    expect(last.url).toBe("https://t.me/kloop_test/120");
    expect(last.text).toBe("Первая строка\nВторая & третья");
    expect(last.views).toBe(1200);
    expect(last.media).toBe("photo");
    expect(last.forwardedFrom).toBe("Другой канал");
    expect(last.publishedAt?.toISOString()).toBe("2026-12-16T10:00:00.000Z");
  });

  it("просмотры с сокращениями", () => {
    expect(parseViews("3.4M")).toBe(3_400_000);
    expect(parseViews("987")).toBe(987);
    expect(parseViews("")).toBeNull();
  });

  it("имя канала из любой записи", () => {
    expect(channelName("@kaktus_media")).toBe("kaktus_media");
    expect(channelName("https://t.me/s/kaktus_media/123")).toBe("kaktus_media");
    expect(channelName("t.me/kaktus_media")).toBe("kaktus_media");
    expect(channelName("не канал")).toBeNull();
  });
});
