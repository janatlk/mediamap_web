import Link from "next/link";

import CaseFiles from "@/components/admin/CaseFiles";
import Marked from "@/components/report/Marked";
import { REPORT_CHANNEL, REPORT_STATUS } from "@/lib/enums";
import { formatDate } from "@/lib/format";
import { requireStaff } from "@/lib/guard";
import { STAFF_LANG, VIOLATION_SLUGS, getDictionary, violationText } from "@/lib/i18n";
import { KG_REGIONS } from "@/lib/regions";
import { approveReport, rejectReport, reopenReport } from "@/server/moderation-actions";
import { loadReports, type Filter, type ReportRow } from "@/server/reports-data";

export const metadata = { title: "Сообщения" };
export const dynamic = "force-dynamic";

/*
  Сообщения и решения по ним.

  Раньше здесь была только очередь непроверенного, и всё решённое исчезало из
  панели навсегда. Теперь фильтр: видно и то, что ждёт, и то, что уже разобрали,
  с возможностью вернуть решение назад.
*/

const dict = getDictionary(STAFF_LANG);
const typeName = (slug: string) => violationText(dict, slug)?.name ?? slug;

const TABS: { value: Filter["status"]; label: string }[] = [
  { value: REPORT_STATUS.PENDING, label: "Ждут проверки" },
  { value: REPORT_STATUS.APPROVED, label: "Подтверждены" },
  { value: REPORT_STATUS.REJECTED, label: "Отклонены" },
  { value: "ALL", label: "Все" },
];

const STATUS_NAME: Record<string, string> = {
  PENDING: "ждёт",
  APPROVED: "подтверждено",
  REJECTED: "отклонено",
};

const FACT_NAME: Record<string, string> = {
  false: "опровергается источниками",
  true: "подтверждается источниками",
  unverified: "источников не нашлось",
};

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; q?: string; page?: string }>;
}) {
  await requireStaff();

  const params = await searchParams;
  const filter: Filter = {
    status: asStatus(params.status),
    query: params.q ?? "",
    page: Number(params.page) || 1,
  };
  const data = await loadReports(filter);

  return (
    <div className="panel">
      <h1>Сообщения</h1>
      <p className="lead">
        Решение принимает человек. Оценка ИИ только задаёт порядок в очереди —
        сверху то, что больше похоже на настоящее нарушение.
      </p>

      <Filters filter={filter} counts={data.counts} />

      {data.rows.length === 0 ? (
        <p className="empty">Ничего не найдено.</p>
      ) : (
        data.rows.map((row) => <Report key={row.id} row={row} />)
      )}

      <Pager filter={filter} page={data.page} pages={data.pages} total={data.total} />
    </div>
  );
}

function asStatus(raw: string | undefined): Filter["status"] {
  const allowed = [...Object.values(REPORT_STATUS), "ALL"];
  return allowed.includes(raw as string) ? (raw as Filter["status"]) : REPORT_STATUS.PENDING;
}

function Filters({ filter, counts }: { filter: Filter; counts: Record<string, number> }) {
  return (
    <>
      {/* Открытая вкладка — не ссылка: переход, которого не будет. Раньше
          все четыре выглядели одинаково, и различить открытую можно было
          только по жирности среди четырёх синих подчёркиваний подряд. */}
      <nav className="tabs">
        {TABS.map((tab) =>
          tab.value === filter.status ? (
            <b key={tab.value} aria-current="page">
              {tab.label} ({counts[tab.value] ?? 0})
            </b>
          ) : (
            <Link key={tab.value} href={link({ ...filter, status: tab.value, page: 1 })}>
              {tab.label} ({counts[tab.value] ?? 0})
            </Link>
          ),
        )}
      </nav>

      {/* Поиск обычной формой на GET: адрес остаётся ссылкой, которой можно
          поделиться с коллегой. */}
      <form className="search" action="/admin" method="get">
        <input type="hidden" name="status" value={filter.status} />
        <input
          type="search"
          name="q"
          size={30}
          defaultValue={filter.query}
          placeholder="Номер, текст, город"
          aria-label="Поиск по сообщениям"
        />{" "}
        <button type="submit">Найти</button>
      </form>
    </>
  );
}

function Report({ row }: { row: ReportRow }) {
  const decided = row.status !== REPORT_STATUS.PENDING;

  return (
    <article className={decided ? "decided" : undefined}>
      <header>
        <span className={`badge ${row.status.toLowerCase()}`}>
          {STATUS_NAME[row.status] ?? row.status}
        </span>{" "}
        {row.headline ?? typeName(row.typeSlug)}
        {row.headline ? ` · ${typeName(row.typeSlug)}` : ""}
        <br />
        {/* Две даты, и путать их нельзя: когда произошло — про случай,
            когда подано — про нашу очередь. У сообщений, поданных до
            появления поля, первой нет, и подставлять туда дату подачи
            значило бы выдумать возраст случая. */}
        <span className="id">
          {row.publicId}
          {row.happenedAt
            ? ` · произошло ${formatDate(row.happenedAt, STAFF_LANG)}`
            : ""}
          {" · подано "}
          {formatDate(row.createdAt, STAFF_LANG)}
          {/* Заявителю из бота не написать: ни аккаунта, ни почты. Решение он
              узнает только по ссылке — проверяющему это стоит знать. */}
          {row.channel === REPORT_CHANNEL.TELEGRAM ? " · через Telegram-бот" : ""}
        </span>
        {" · "}
        <Assessment row={row} />
        {/* Ссылки на само нарушение. В списке по двадцать пять карточек, и без
            них нельзя было ни открыть дело отдельно, ни переслать коллеге, ни
            посмотреть, что по этому сообщению видит заявитель. */}
        {row.receiptToken ? (
          <>
            {" · "}
            <a
              href={`/${STAFF_LANG}/report/sent/${row.receiptToken}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              как видит заявитель
            </a>
          </>
        ) : null}
        {row.status === REPORT_STATUS.APPROVED ? (
          <>
            {" · "}
            <a
              href={`/${STAFF_LANG}/cases/${row.publicId}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              опубликованный случай
            </a>
          </>
        ) : null}
      </header>

      <div>
        {/* Рассказ заявителя с подсвеченными цитатами модели: видно, за
            какие куски она зацепилась, без чтения разбора целиком. */}
        <Marked text={row.story ?? ""} markers={row.markers} />

        {/* Ссылка и файлы заявителя — сразу под его словами: это часть
            заявления, а не приложение к разбору ИИ. */}
        <p className="note">
          {row.link ? (
            <a href={row.link} target="_blank" rel="noopener noreferrer nofollow">
              {row.source ?? row.link}
            </a>
          ) : (
            "ссылки нет"
          )}
          {row.city ? ` · ${row.city}` : ""}
        </p>

        {/* Приложенное — то, ради чего проверку вообще можно провести:
            публикацию к этому времени часто уже удалили. Здесь же решается,
            показывать ли файл на опубликованной странице случая. */}
        <CaseFiles items={row.attachments} />

        <Reasoning row={row} />

        {/* Рекомендация по терминологии — открыто, не в «Разборе ИИ»: её
            видит заявитель, а после публикации и все, и проверяющий должен
            знать, что она будет на странице. Текст — полный, проекта. */}
        {row.terminology ? (
          <div className="warn">
            <p>
              <b>Рекомендация по терминологии</b>{" "}
              <span className="note">— её видит заявитель, а после подтверждения все на странице случая</span>
            </p>
            <p>{dict.assessment.terminologyText}</p>
          </div>
        ) : null}

      </div>

      {/*
        У рассмотренного форма спрятана. На вкладке «Подтверждены» их
        шестьдесят с лишним, и каждое разворачивало пять полей и три кнопки:
        экран был занят правкой того, что править никто не собирался.
        Решение уже принято, и по умолчанию его надо читать, а не
        переписывать.
      */}
      {decided ? (
        <details>
          <summary>Изменить решение</summary>
          <Decide row={row} />
        </details>
      ) : (
        <Decide row={row} />
      )}
    </article>
  );
}

function Assessment({ row }: { row: ReportRow }) {
  // Правка человека показывается вместо оценки модели, но с пометкой чья
  // она: иначе через месяц не отличить, что решила модель, а что сотрудник.
  const edited = row.reviewVerdict !== null || row.reviewConfidence !== null;
  const finalVerdict = row.reviewVerdict ?? row.aiVerdict;
  const finalConfidence = row.reviewConfidence ?? row.aiConfidence;

  if (!finalVerdict || finalConfidence === null) {
    return <span className="note">оценки нет</span>;
  }

  const percent = Math.round(finalConfidence * 100);
  const agrees = finalVerdict === row.typeSlug;
  const verdict = finalVerdict === "unclear" ? "не является нарушением" : typeName(finalVerdict);

  return (
    <span className="note">
      {edited ? "правка проверяющего" : "ИИ"}: {verdict}, {percent}%
      {/* Расхождение с выбором заявителя — главное, ради чего оценка нужна
          проверяющему: значит вид, скорее всего, надо поменять. */}
      {!agrees && finalVerdict !== "unclear" ? " · заявитель выбрал другой вид" : ""}
      {edited ? "" : chosenNote(row, finalVerdict)}
      {row.aiSource === "rules" && !edited ? " · по словарю, не моделью" : ""}
    </span>
  );
}

/**
 * Ответ по тому виду, о котором заявил человек.
 *
 * Общий вердикт отвечает на вопрос «что модель нашла», а заявитель спрашивал
 * другое: «то, о чём я написал, — это оно?». Числа у этих вопросов разные, и
 * без второго выходило, что на заявку о мошенничестве панель показывала 99%
 * уверенности в том, что перед нами не язык вражды.
 *
 * Число здесь — вероятность нарушения заявленного вида, а не уверенность
 * модели в своём ответе. Молчим только когда сказать нечего: этот вид не
 * проверяли или он и есть общий вердикт, уже показанный выше.
 */
function chosenNote(row: ReportRow, finalVerdict: string | null): string {
  const check = row.checks?.[row.typeSlug];
  if (!check || finalVerdict === row.typeSlug) return "";

  // Ниже порога число не показываем: модель почти никогда не пишет ноль и
  // на заведомо чистых текстах ставит 1-2%. Это её привычка, а не сомнение,
  // и «язык вражды 1%» читалось как «немножко есть». Решение проекта.
  const percent = Math.round(check.confidence * 100);
  if (percent < NOTHING_BELOW) return ` · ${typeName(row.typeSlug)}: признаков нет`;

  return ` · ${typeName(row.typeSlug)}: ${percent}%`;
}

/** Порог «признаков нет», в процентах. */
const NOTHING_BELOW = 3;

/** Разбор целиком: почему так решено, что проверить и чем кончилась проверка. */
function Reasoning({ row }: { row: ReportRow }) {
  const summary = readable(row.aiSummary);
  // Разбор по заявленному виду. Идёт первым и подписан: это ответ на вопрос
  // заявителя, а summary — ответ той головы, которая отработала первой.
  const chosen = readable(row.checks?.[row.typeSlug]?.explanation ?? null);
  if (!summary && !chosen && !row.claim && !row.aiExtractedText && !row.aiError) {
    return null;
  }

  return (
    // Открыт сразу: разбор — первое, что нужно проверяющему, и раньше его
    // приходилось разворачивать на каждой карточке. Свернуть можно.
    <details open>
      <summary>Разбор ИИ</summary>

      {/* Что модель списала со снимка. Идёт первым: когда картинка есть,
          вердикт вынесен по этому тексту, а не по словам заявителя, и
          сверять надо в первую очередь его. */}
      {row.aiExtractedText ? (
        <>
          <p>
            <i>Со снимка прочитано:</i>
          </p>
          <Marked text={row.aiExtractedText} markers={row.markers} />
        </>
      ) : null}

      {chosen ? (
        <p>
          <i>{typeName(row.typeSlug)}:</i> {chosen}
        </p>
      ) : null}

      {/* За что зацепилась модель. Список, а не сплошной текст: это
          перечень улик, и читают его по одной. */}
      {row.markers.length ? (
        <>
          <p>
            <i>Зацепилась за:</i>
          </p>
          <ul>
            {row.markers.map((marker) => (
              <li key={marker}>{marker}</li>
            ))}
          </ul>
        </>
      ) : null}

      {/*
        Статья закона. Показываем только здесь, а не заявителю и не на
        опубликованной странице: справочник статей пока черновой, и до
        подписи юриста это сведение для проверяющего, а не для публики.
      */}
      {row.law ? (
        <p className="error">
          <strong>Может подпадать под {row.law.label}</strong> — {row.law.title}.
          <br />
          {row.law.why}
          <br />
          <span className="note">
            {row.law.act} · уверенность {Math.round(row.law.confidence * 100)}% ·{" "}
            {row.law.checked}. Квалификацию даёт суд; это не юридическое
            заключение.
          </span>
        </p>
      ) : null}

      {summary && summary !== chosen ? <p>{summary}</p> : null}

      {/* Почему не сработало. Стоит первым: если ссылку не открыли, всё
          ниже сделано по одному пересказу заявителя, и знать это надо
          раньше, чем читать вывод. */}
      {row.aiError ? (
        <p>
          <i>Не сработало:</i> {row.aiError}
        </p>
      ) : null}

      {row.claim ? (
        <p>
          Проверить утверждение: «{row.claim}»
          {row.factVerdict ? ` — ${FACT_NAME[row.factVerdict] ?? row.factVerdict}` : ""}
        </p>
      ) : null}

      {row.sources.length ? (
        <ul>
          {row.sources.map((source) => (
            <li key={source}>
              <a href={source} target="_blank" rel="noopener noreferrer nofollow">
                {hostOf(source)}
              </a>
            </li>
          ))}
        </ul>
      ) : null}

      {/* Ссылку модель способна выдумать. Открыть и посмотреть — обязательно. */}
      {row.sources.length ? (
        <p className="note">Источники подобрала модель — откройте их, прежде чем опираться.</p>
      ) : null}
    </details>
  );
}

/*
  Решение по сообщению — и его правка.

  Форма одна на оба состояния. Раньше их было две: у нерассмотренного —
  поля, у рассмотренного — только «вернуть в очередь». Выходило, что
  исправить собственную опечатку в заголовке или заметке можно было, лишь
  отправив дело обратно в очередь, а вердикт и уверенность не правились
  вовсе — они так и оставались тем, что выдала модель.

  Все поля показывают текущее значение, а не пустоту: сохранение перезаписывает
  их целиком, и пустое поле «заметка» стёрло бы написанное в прошлый раз.
*/
function Decide({ row }: { row: ReportRow }) {
  const decided = row.status !== REPORT_STATUS.PENDING;
  // Тот же текст, что в «Разборе ИИ» выше: ответ по виду заявителя, а нет
  // его — общий вывод модели.
  const aiText =
    readable(row.checks?.[row.typeSlug]?.explanation ?? null) ??
    (row.aiSource === "model" ? readable(row.aiSummary) : null);

  // Что стоит сейчас — чтобы сказать это словами в пустом пункте списка.
  // «как решил ИИ» не отвечало на вопрос «а как он решил»: чтобы узнать,
  // приходилось поднимать глаза в шапку карточки.
  const aiName =
    row.aiVerdict === null
      ? "оценки нет"
      : row.aiVerdict === "unclear"
        ? "не является нарушением"
        : typeName(row.aiVerdict);

  return (
    <footer>
      <form>
        <input type="hidden" name="id" value={row.id} />

        <p className="note">Пустое поле — остаётся то, что решил ИИ.</p>

        <p>
          <label htmlFor={`headline-${row.id}`}>Заголовок случая</label>
          <br />
          <input
            id={`headline-${row.id}`}
            type="text"
            name="headline"
            size={60}
            defaultValue={row.headline ?? ""}
            // Серым — не пример, а подсказка: что писать и кто это увидит.
            placeholder="Что произошло, одной строкой. Видна всем на сайте"
          />
        </p>

        <p>
          <label htmlFor={`region-${row.id}`}>Область</label>{" "}
          <select
            id={`region-${row.id}`}
            name="region"
            defaultValue={row.regionCode ?? ""}
          >
            <option value="">не указана</option>
            {KG_REGIONS.map((region) => (
              <option key={region.code} value={region.code}>
                {region.name.ru}
              </option>
            ))}
          </select>{" "}
          <span className="note">
            Без области подтверждённый случай есть в списке на сайте, но не на карте.
          </span>
        </p>

        <p>
          <label htmlFor={`verdict-${row.id}`}>Вердикт</label>{" "}
          <select
            id={`verdict-${row.id}`}
            name="verdict"
            defaultValue={row.reviewVerdict ?? ""}
          >
            {/* Пустой пункт — не «ничего», а «оставить как решила модель».
                Без него правка вердикта стала бы обязательной на каждом
                сообщении, включая те, где с моделью и так согласны. */}
            <option value="">оставить: {aiName}</option>
            <option value="unclear">не является нарушением</option>
            {VIOLATION_SLUGS.map((slug) => (
              <option key={slug} value={slug}>
                {typeName(slug)}
              </option>
            ))}
          </select>{" "}
          <label htmlFor={`confidence-${row.id}`}>Уверенность</label>{" "}
          <input
            id={`confidence-${row.id}`}
            type="number"
            name="confidence"
            min={0}
            max={100}
            step={1}
            size={4}
            // == null ловит и null, и undefined: у старых записей поля
            // может не быть вовсе, и тогда в атрибут уезжал NaN.
            // Стоит число ИИ — его и правят. Не тронули — правкой не считается.
            defaultValue={
              row.reviewConfidence != null
                ? Math.round(row.reviewConfidence * 100)
                : row.aiConfidence != null
                  ? Math.round(row.aiConfidence * 100)
                  : ""
            }
            placeholder="0–100"
          />
          %
          {/* Подсказка словами рядом: в числовом поле длинный серый текст не
              помещается. Число ИИ сказано здесь же — раньше оно стояло
              серым в самом поле. */}

        </p>

        {/* Текст ИИ правится здесь же, одной формой с решением, — и до
            публикации, и после (через «Изменить решение»). Модель пишет
            то коряво, то мимо сути; поправленное видят заявитель и все на
            странице случая вместо её варианта. */}
        {aiText ? (
          <p>
            <label htmlFor={`ai-${row.id}`}>Разбор ИИ — можно поправить</label>
            <br />
            <input type="hidden" name="aiTextWas" value={aiText} />
            <textarea id={`ai-${row.id}`} name="aiText" rows={4} cols={70} defaultValue={aiText} />
          </p>
        ) : null}

        <p>
          <label htmlFor={`note-${row.id}`}>Экспертное пояснение</label>
          <br />
          {/* Одно поле вместо двух («пояснение» и «заметка»): по сути это
              одно и то же — слово эксперта о случае. Видят заявитель и, после
              подтверждения, все на странице случая. В поле сразу стоит то,
              что было написано раньше в обоих. */}
          <textarea
            id={`note-${row.id}`}
            name="note"
            rows={4}
            cols={70}
            defaultValue={[...new Set([row.reviewSummary, row.moderatorComment].filter(Boolean))].join("\n\n")}
          />
        </p>

        {/*
          Три кнопки в ряд, одинаковые с виду, — и любая из них решала судьбу
          сообщения. Теперь видно, какая главная: подтверждение выделено,
          отказ стоит рядом обычной кнопкой, а возврат в очередь отбит вправо
          — он не про решение, а про откат.
        */}
        <p className="actions">
          <button type="submit" className="primary" formAction={approveReport}>
            {decided ? "Сохранить как подтверждённое" : "Подтвердить"}
          </button>
          <button type="submit" formAction={rejectReport}>
            {decided ? "Сохранить как отклонённое" : "Отклонить"}
          </button>
        </p>

        {/* Отдельной строкой, а не третьей кнопкой в ряду: возврат правки в
            полях не сохраняет — он про статус. Стоял рядом с решениями, и
            нажимался вместо «Сохранить». */}
        {decided ? (
          <p className="undo">
            <button type="submit" formAction={reopenReport}>
              Вернуть в очередь
            </button>{" "}
            <span className="note">правки в полях не сохранятся</span>
          </p>
        ) : null}

        {decided ? (
          <p className="note">
            {STATUS_NAME[row.status]}
            {row.reviewedAt ? ` ${formatDate(row.reviewedAt, STAFF_LANG)}` : ""}
            {row.reviewedBy ? `, ${row.reviewedBy}` : ""}
          </p>
        ) : null}
      </form>
    </footer>
  );
}

function Pager({ filter, page, pages, total }: {
  filter: Filter;
  page: number;
  pages: number;
  total: number;
}) {
  return (
    <p className="note">
      Всего {total}
      {pages > 1 ? `, страница ${page} из ${pages}` : ""}
      {page > 1 ? <> · <Link href={link({ ...filter, page: page - 1 })}>назад</Link></> : null}
      {page < pages ? <> · <Link href={link({ ...filter, page: page + 1 })}>дальше</Link></> : null}
    </p>
  );
}

function link(filter: Filter): string {
  const params = new URLSearchParams({ status: String(filter.status) });
  if (filter.query) params.set("q", filter.query);
  if (filter.page > 1) params.set("page", String(filter.page));
  return `/admin?${params}`;
}

/**
 * У записей, снятых разбором по словам, в aiSummary лежит не текст, а перечень
 * кодов: «markersFound,matchesChoice,noLink,brief». Человеку он ничего не
 * говорит. Показываем только то, что действительно написано словами.
 */
function readable(summary: string | null): string | null {
  const text = (summary ?? "").trim();
  return text && text.includes(" ") ? text : null;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
