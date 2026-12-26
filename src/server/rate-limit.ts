import { createHash } from "node:crypto";
import { headers } from "next/headers";

/*
  Ограничение частоты отправки.

  Считаем в памяти, а не в базе, и держим не адрес, а его отпечаток.
  Причина не в экономии: сайт обещает анонимность, а таблица «кто и когда
  отправлял» — это журнал обращений с привязкой к адресу. Отпечаток
  односторонний, соль своя у каждого запуска, и после перезапуска связь с
  адресом восстановить нельзя даже нам.

  Чем это платим: счётчик обнуляется при перезапуске, и на нескольких
  копиях приложения у каждой он свой. Для защиты от человека, который в
  сердцах жмёт кнопку двадцать раз, этого хватает. Против настоящего
  напора нужен общий счётчик — Redis или та же защита у входа на сервер.

  Пауза растёт постепенно. Раньше первое же превышение закрывало отправку
  почти на час — а человек, который увидел три нарушения подряд и написал о
  каждом, ничего дурного не делал и оказывался наказан наравне со спамером.
  Теперь первая пауза короткая, чтобы просто сбить темп, и только упорство
  подряд стоит по-настоящему.

  Второй заход по той же грабле был тоньше. «Серия» считалась в окне памяти,
  то есть за целый час: три сообщения за час — и человек упирался в паузу,
  шесть — и получал пятнадцать минут. Слово «подряд» в коде означало совсем
  не то, что значит для человека. Окно серии теперь своё и короткое, а память
  о паузах живёт отдельно и сама затухает.
*/

/** Сколько сообщений подряд пропускаем, прежде чем притормозить. */
const BURST = 5;

/**
 * В каком окне считается «подряд».
 *
 * Пять сообщений за пять минут — это человек, который жмёт кнопку, а не
 * рассказывает о пяти разных случаях: на каждое нужно написать пару абзацев.
 * Растянутые по часу пять сообщений — обычная работа, и трогать её нельзя.
 */
const BURST_WINDOW_MS = 5 * 60 * 1000;

/** Пауза растёт: сбить темп → настойчивому → упорному. */
const PAUSES_MS = [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000];

/** Сколько помним о человеке после последней отправки. */
const MEMORY_MS = 60 * 60 * 1000;

/**
 * Через сколько тишины прощаем прошлые паузы.
 *
 * Без этого счётчик рос до конца часа: один раз попавшись утром, человек
 * получал следующую паузу сразу длинной, хотя вёл себя нормально уже
 * полчаса. Наказание должно кончаться вместе с поводом.
 */
const FORGIVE_MS = 15 * 60 * 1000;

/** Соль живёт ровно столько, сколько процесс. Между запусками — новая. */
const SALT = createHash("sha256").update(String(Math.random())).digest("hex");

export type Record = {
  /** Время отправок, попавших в текущую серию. */
  times: number[];
  /** Сколько раз этот отправитель уже упирался в ограничение. */
  pauses: number;
  /** Когда упёрся в последний раз — по нему паузы и прощаются. */
  lastPauseAt: number;
  /** До какого момента отправка закрыта. */
  blockedUntil: number;
};

/*
  Настройки вынесены в объект, потому что счётчик теперь не один.

  Подача сообщения и проверка изображения — разные действия с разной ценой,
  и мешать их в одном счёте нельзя: человек, проверивший пять картинок, не
  должен обнаружить, что ему закрыли и подачу заявки. Числа для проверки
  мягче: она никого не беспокоит и ничего не публикует, но стоит нам
  запроса к модели.
*/
export type Limits = {
  burst: number;
  windowMs: number;
  pausesMs: number[];
  forgiveMs: number;
};

export const SUBMIT_LIMITS: Limits = {
  burst: BURST,
  windowMs: BURST_WINDOW_MS,
  pausesMs: PAUSES_MS,
  forgiveMs: FORGIVE_MS,
};

export const CHECK_LIMITS: Limits = {
  burst: 10,
  windowMs: 5 * 60 * 1000,
  pausesMs: [30 * 1000, 60 * 1000, 5 * 60 * 1000],
  forgiveMs: 10 * 60 * 1000,
};

/*
  Ассистент. Вопросы идут чаще, чем подача и проверка: человек уточняет,
  переспрашивает, и десяток реплик за пять минут — обычный разговор. Но
  каждая стоит запроса к модели, и тот, кто гонит их без перерыва, уже не
  разговаривает.
*/
export const ASSISTANT_LIMITS: Limits = {
  burst: 12,
  windowMs: 5 * 60 * 1000,
  pausesMs: [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000],
  forgiveMs: 15 * 60 * 1000,
};

/*
  Вход по паролю — в панель и в кабинет, счёт у них общий: пароль
  сотрудника подходит к обеим формам, и с двумя счётчиками подбирать можно
  было бы вдвое быстрее. Здесь считаем не вежливость, а перебор пароля: пять
  попыток за четверть часа — больше, чем нужно человеку, который ошибся
  раскладкой, и смехотворно мало для подбора. Пауза растёт до часа.

  Счёт двойной: по адресу и по учётной записи. Только по адресу — и
  перебор с тысячи адресов идёт без помех. Только по записи — и любой
  может запереть модератора, вводя его почту. Поэтому пауза по записи
  короче и потолок у неё пятнадцать минут.
*/
export const LOGIN_LIMITS: Limits = {
  burst: 5,
  windowMs: 15 * 60 * 1000,
  pausesMs: [60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000, 60 * 60 * 1000],
  forgiveMs: 60 * 60 * 1000,
};

export const ACCOUNT_LOGIN_LIMITS: Limits = {
  burst: 10,
  windowMs: 15 * 60 * 1000,
  pausesMs: [60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000],
  forgiveMs: 60 * 60 * 1000,
};

/*
  Регистрация. Ограничивать по учётной записи нечего, её ещё нет, — только
  по адресу: чтобы не заводили аккаунты сотнями и не выясняли по ответу
  «почта занята», кто у нас есть. Порог вдвое выше, чем у входа: за одним
  адресом бывает целый класс на занятии или абоненты мобильного оператора.
*/
export const REGISTER_LIMITS: Limits = {
  burst: 10,
  windowMs: 15 * 60 * 1000,
  pausesMs: [60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000],
  forgiveMs: 60 * 60 * 1000,
};

/*
  Перевод новостей. Считаем только те, что пришлось делать модели: готовый
  перевод отдаётся из базы и не стоит ничего. Порог высокий — человек,
  который переводит подряд всю страницу дайджеста, ничего дурного не делает,
  а за одним адресом мобильного оператора таких бывает несколько.
*/
export const TRANSLATE_LIMITS: Limits = {
  burst: 30,
  windowMs: 5 * 60 * 1000,
  pausesMs: [30 * 1000, 60 * 1000, 5 * 60 * 1000],
  forgiveMs: 10 * 60 * 1000,
};

const hits = new Map<string, Record>();
const logins = new Map<string, Record>();
const accountLogins = new Map<string, Record>();
const registrations = new Map<string, Record>();
const checks = new Map<string, Record>();
const questions = new Map<string, Record>();
const translations = new Map<string, Record>();

/**
 * Адрес отправителя.
 *
 * За обратным прокси настоящий адрес приходит в заголовке. Заголовок
 * подделывается, но подделать его может только тот, кто и так уже внутри:
 * снаружи его перезапишет прокси.
 */
async function callerFingerprint(): Promise<string> {
  const head = await headers();
  const address =
    head.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    head.get("x-real-ip") ??
    "unknown";
  return createHash("sha256").update(SALT).update(address).digest("hex");
}

export const fresh = (): Record => ({
  times: [],
  pauses: 0,
  lastPauseAt: 0,
  blockedUntil: 0,
});

/**
 * Можно ли принять ещё одно сообщение с этого адреса.
 *
 * Считает попытку сразу: если вернули true, место в серии уже занято.
 * Возвращает и сколько ждать — человеку надо сказать не «нельзя», а
 * «нельзя ещё полминуты».
 */
export async function takeSubmitSlot(): Promise<Decision> {
  return take(hits, SUBMIT_LIMITS);
}

/**
 * Можно ли проверить ещё одно изображение.
 *
 * Свой счёт, отдельно от подачи сообщений: проверка открыта всем и без
 * входа, и её щедрость не должна отражаться на том, кто хочет сообщить о
 * нарушении.
 */
export async function takeCheckSlot(): Promise<Decision> {
  return take(checks, CHECK_LIMITS);
}

/** Можно ли задать ассистенту ещё один вопрос. Свой счёт, как у проверки. */
export async function takeAssistantSlot(): Promise<Decision> {
  return take(questions, ASSISTANT_LIMITS);
}

/** Можно ли попросить у модели ещё один перевод новости. Готовые не считаем. */
export async function takeTranslateSlot(): Promise<Decision> {
  return take(translations, TRANSLATE_LIMITS);
}

/** Можно ли завести с этого адреса ещё один аккаунт. */
export async function takeRegisterSlot(): Promise<Decision> {
  return take(registrations, REGISTER_LIMITS);
}

/**
 * Можно ли ещё раз попробовать войти — с этого адреса и в эту учётную
 * запись. Обе проверки считают попытку сразу. Почта — строчными буквами:
 * иначе у каждого написания был бы свой счёт.
 */
export async function takeLoginSlot(email: string): Promise<Decision> {
  const byAddress = await take(logins, LOGIN_LIMITS);
  if (!byAddress.ok) return byAddress;
  const key = createHash("sha256").update(SALT).update(`login:${email}`).digest("hex");
  const { decision, next } = decide(accountLogins.get(key) ?? fresh(), Date.now(), ACCOUNT_LOGIN_LIMITS);
  accountLogins.set(key, next);
  return decision;
}

/**
 * Вход состоялся целиком — счёт по этой записи начинается заново.
 *
 * У сотрудника «целиком» значит с кодом из телефона, а не после пароля:
 * иначе тот, кто пароль уже знает, вводил бы его между попытками, обнулял
 * счёт и перебирал код дальше.
 *
 * По адресу возвращаем только последнюю попытку, а не весь счёт. Удачные
 * входы людей за одним адресом друг другу не мешают, а вход в собственный
 * аккаунт не стирает подборщику неудачи по чужим.
 */
export async function loginSucceeded(email: string): Promise<void> {
  accountLogins.delete(createHash("sha256").update(SALT).update(`login:${email}`).digest("hex"));

  const key = await callerFingerprint();
  const record = logins.get(key);
  if (record) logins.set(key, { ...record, times: record.times.slice(0, -1) });
}

async function take(store: Map<string, Record>, limits: Limits): Promise<Decision> {
  const key = await callerFingerprint();
  const now = Date.now();

  const { decision, next } = decide(store.get(key) ?? fresh(), now, limits);
  store.set(key, next);
  return decision;
}

export type Decision = { ok: true } | { ok: false; seconds: number };

/**
 * Само решение — отдельно от адресов, времени и карты в памяти.
 *
 * Вынесено не ради красоты: в этом расчёте уже дважды пряталась ошибка,
 * которую не увидеть, не проиграв десяток отправок по часам. Чистой функции
 * можно подсунуть любое «сейчас» и проверить всю лестницу за миллисекунду.
 */
export function decide(
  record: Record,
  now: number,
  limits: Limits = SUBMIT_LIMITS,
): { decision: Decision; next: Record } {
  if (now < record.blockedUntil) {
    return {
      decision: { ok: false, seconds: Math.ceil((record.blockedUntil - now) / 1000) },
      next: record,
    };
  }

  // Серия — только недавние отправки. Всё, что старше окна, к «подряд»
  // отношения не имеет и на счёт не идёт.
  const times = record.times.filter((time) => now - time < limits.windowMs);

  // Вёл себя прилично достаточно долго — прошлые паузы прощаются.
  const pauses =
    record.lastPauseAt && now - record.lastPauseAt > limits.forgiveMs ? 0 : record.pauses;

  if (times.length >= limits.burst) {
    const step = Math.min(pauses, limits.pausesMs.length - 1);
    const wait = limits.pausesMs[step];

    return {
      decision: { ok: false, seconds: Math.ceil(wait / 1000) },
      next: { times: [], pauses: pauses + 1, lastPauseAt: now, blockedUntil: now + wait },
    };
  }

  return {
    decision: { ok: true },
    next: { ...record, pauses, times: [...times, now] },
  };
}

/*
  Раз в час подчищаем карту. Без этого она растёт на каждый новый адрес и
  не уменьшается никогда: отправил человек однажды — и его отпечаток живёт
  в памяти до перезапуска.
*/
const sweeper = setInterval(() => {
  const now = Date.now();
  for (const store of [hits, checks, questions, translations, logins, accountLogins, registrations]) sweep(store, now);
}, MEMORY_MS);

function sweep(store: Map<string, Record>, now: number): void {
  for (const [key, record] of store) {
    // Окно у входа длиннее, чем у подачи: чистим по самому длинному.
    const times = record.times.filter((time) => now - time < LOGIN_LIMITS.windowMs);
    const stale = now - Math.max(record.lastPauseAt, ...record.times, 0) > MEMORY_MS;
    if (times.length === 0 && now > record.blockedUntil && stale) store.delete(key);
    else store.set(key, { ...record, times });
  }
}

// Иначе процесс не завершится: таймер держит его открытым.
sweeper.unref?.();
