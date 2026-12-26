import Link from "next/link";

import CaseFiles from "@/components/admin/CaseFiles";
import PublicComment from "@/components/admin/PublicComment";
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

/*
  Состояние дела словами, и сразу — видно ли оно на сайте. Раньше плашка
  говорила «подтверждено», а опубликовано ли это, приходилось догадываться:
  проверяющие спрашивали, «ушло ли на сайт».
*/
const STATUS_NAME: Record<string, string> = {
  PENDING: "ждёт проверки",
  APPROVED: "подтверждено · на сайте",
  REJECTED: "отклонено",
};

const FACT_NAME: Record<string, string> = {
  false: "опровергается источниками",
  true: "подтверждается источниками",
  unverified: "источников не нашлось",
};

type Search = { status?: string; q?: string; page?: string; done?: string; n?: string };

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Search>;
}) {
  await requireStaff();

  const params = await searchParams;
  const filter: Filter = {
    status: asStatus(params.status),
    query: params.q ?? "",
    page: Number(params.page) || 1,
  };
  const data = await loadReports(filter);
  const done = doneOf(params);

  return (
    <div className="panel">
      <h1>Сообщения</h1>
      <p className="lead">
        Решение принимает человек. Оценка ИИ только задаёт порядок в очереди —
        сверху то, что больше похоже на настоящее нарушение.
      </p>

      {done ? <Done done={done} /> : null}

      <Filters filter={filter} counts={data.counts} />

      {data.rows.length === 0 ? (
        <p className="empty">
          {filter.status === REPORT_STATUS.PENDING && !filter.query
            ? "Всё проверено: новых сообщений нет."
            : "Ничего не найдено."}
        </p>
      ) : (
        data.rows.map((row) => (
          <Report key={row.id} row={row} filter={filter} saved={done?.publicId === row.publicId} />
        ))
      )}

      <Pager filter={filter} page={data.page} pages={data.pages} total={data.total} />
    </div>
  );
}

function asStatus(raw: string | undefined): Filter["status"] {
  const allowed = [...Object.values(REPORT_STATUS), "ALL"];
  return allowed.includes(raw as string) ? (raw as Filter["status"]) : REPORT_STATUS.PENDING;
}

/* --- что только что сделано --- */

type DoneInfo = { kind: "approved" | "rejected" | "saved" | "reopened"; publicId: string | null };

/** Пометка из адреса после решения. Номер — только по образцу, это адрес. */
function doneOf(params: Search): DoneInfo | null {
  const kinds = ["approved", "rejected", "saved", "reopened"] as const;
  const kind = kinds.find((item) => item === params.done);
  if (!kind) return null;
  const publicId = params.n && /^[A-Za-z0-9-]{1,40}$/.test(params.n) ? params.n : null;
  return { kind, publicId };
}

/*
  Подтверждение после решения. Раньше его не было вовсе: карточка молча
  исчезала из очереди, и было непонятно, сохранилось ли и ушло ли на сайт.
*/
function Done({ done }: { done: DoneInfo }) {
  const number = done.publicId ?? "Сообщение";
  const caseLink = done.publicId ? (
    <>
      {" "}
      <a href={`/${STAFF_LANG}/cases/${done.publicId}`} target="_blank" rel="noopener noreferrer">
        Открыть на сайте
      </a>
    </>
  ) : null;

  const text = {
    approved: <>{number} подтверждено и опубликовано на сайте.{caseLink}</>,
    rejected: <>{number} отклонено. На сайте его нет.</>,
    saved: <>Изменения в {number} сохранены.</>,
    reopened: <>{number} возвращено в очередь «Ждут проверки». На сайте его нет.</>,
  }[done.kind];

  return (
    <p className="done" role="status">
      <b>Готово.</b> {text}
    </p>
  );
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
          size={34}
          defaultValue={filter.query}
          placeholder="Номер, заголовок, слово или город"
          aria-label="Поиск по сообщениям"
        />{" "}
        <button type="submit">Найти</button>
        {filter.query ? (
          <>
            {" "}
            <Link href={link({ ...filter, query: "", page: 1 })}>сбросить поиск</Link>
          </>
        ) : null}
      </form>
    </>
  );
}

function Report({ row, filter, saved }: { row: ReportRow; filter: Filter; saved: boolean }) {
  const decided = row.status !== REPORT_STATUS.PENDING;

  return (
    <article id={`r-${row.id}`} className={[decided ? "decided" : "", saved ? "saved" : ""].join(" ").trim() || undefined}>
      <header>
        <span className={`badge ${row.status.toLowerCase()}`}>
          {STATUS_NAME[row.status] ?? row.status}
        </span>{" "}
        <b>{row.headline ?? typeName(row.typeSlug)}</b>
        {row.headline ? ` · ${typeName(row.typeSlug)}` : ""}
        {saved ? <span className="note"> · только что сохранено</span> : null}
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
        <br />
        {/* Оценка ИИ — отдельной строкой: раньше она терялась в хвосте
            строки с номером и датами. */}
        <Assessment row={row} />
        {/* Кто и когда решил — на виду, а не внутри свёрнутой формы. */}
        {decided ? <Verdict row={row} /> : null}
      </header>

      <div>
        {/* Рассказ заявителя с подсвеченными цитатами модели: видно, за
            какие куски она зацепилась, без чтения разбора целиком. */}
        <Marked text={row.story ?? ""} markers={row.markers} />
        {/* Рассказ выше — как прислан. Сказать, что на сайте стоит другое,
            надо здесь же: форма у решённого свёрнута. */}
        {row.story && row.publicStory !== null ? (
          <p className="note">
            {row.publicStory
              ? "Это исходный текст. Для сайта он отредактирован — см. «Рассказ на сайте» в форме."
              : "Это исходный текст. На сайте рассказ не показывается."}
          </p>
        ) : null}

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
        <details className="change">
          <summary>Изменить решение или текст</summary>
          <Decide row={row} filter={filter} />
        </details>
      ) : (
        <Decide row={row} filter={filter} />
      )}
    </article>
  );
}

/** Решение по делу одной строкой: что, когда, кто — и есть ли оно на сайте. */
function Verdict({ row }: { row: ReportRow }) {
  const when = row.reviewedAt ? ` ${formatDate(row.reviewedAt, STAFF_LANG)}` : "";
  const who = row.reviewedBy ? `, ${row.reviewedBy}` : "";

  if (row.status === REPORT_STATUS.APPROVED) {
    return (
      <p className="state">
        Подтверждено{when}{who}. Случай виден всем на сайте:{" "}
        <a href={`/${STAFF_LANG}/cases/${row.publicId}`} target="_blank" rel="noopener noreferrer">
          открыть
        </a>
      </p>
    );
  }
  return (
    <p className="state">
      Отклонено{when}{who}. На сайте не показывается.
    </p>
  );
}

function Assessment({ row }: { row: ReportRow }) {
  // Правка человека показывается вместо оценки модели, но с пометкой чья
  // она: иначе через месяц не отличить, что решила модель, а что сотрудник.
  const edited = row.reviewVerdict !== null || row.reviewConfidence !== null;
  const finalVerdict = row.reviewVerdict ?? row.aiVerdict;
  const finalConfidence = row.reviewConfidence ?? row.aiConfidence;

  if (!finalVerdict || finalConfidence === null) {
    return <span className="note">ИИ это сообщение не оценивал</span>;
  }

  const percent = Math.round(finalConfidence * 100);
  const agrees = finalVerdict === row.typeSlug;
  const verdict = finalVerdict === "unclear" ? "не является нарушением" : typeName(finalVerdict);

  return (
    <span className="assess">
      {edited ? "Оценка проверяющего" : "Оценка ИИ"}: <b>{verdict}</b>, {percent}%
      {/* Расхождение с выбором заявителя — главное, ради чего оценка нужна
          проверяющему: значит вид, скорее всего, надо поменять. */}
      {!agrees && finalVerdict !== "unclear" ? " · заявитель выбрал другой вид" : ""}
      {edited ? "" : chosenNote(row, finalVerdict)}
      {row.aiSource === "rules" && !edited
        ? " · ИИ был недоступен, оценка грубая — по списку слов"
        : ""}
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

/**
 * Главный текст разбора — тот, что видят заявитель и сайт: ответ по виду
 * заявителя, а нет его — общий вывод модели.
 */
function aiTextOf(row: ReportRow): string | null {
  return (
    readable(row.checks?.[row.typeSlug]?.explanation ?? null) ??
    (row.aiSource === "model" ? readable(row.aiSummary) : null)
  );
}

/**
 * Почему разбор неполный — словами, а не кодом сервиса.
 *
 * В панель попадают только удавшиеся разборы, и ошибка у них бывает одна по
 * сути: ссылку открыть не вышло, и модель разобрала пересказ заявителя.
 * Раньше здесь стояло «Не сработало: ML-сервис ответил 422», и проверяющие
 * шли выяснять, сломалось ли что-то.
 */
function aiProblem(error: string): string {
  const text = error.toLowerCase();
  let why = "площадка не отдала запись";
  if (/\b422\b/.test(text)) why = "запись закрыта, удалена или требует входа";
  else if (/timeout|timed out|abort/.test(text)) why = "площадка отвечала слишком долго";
  else if (/fetch failed|econn|enotfound|\b5\d\d\b/.test(text)) why = "площадка или сервис были недоступны";
  return `Ссылку открыть не удалось (${why}). Разбор сделан по словам заявителя — откройте ссылку сами и сверьте.`;
}

/** Разбор целиком: почему так решено, что проверить и чем кончилась проверка. */
function Reasoning({ row }: { row: ReportRow }) {
  const decided = row.status !== REPORT_STATUS.PENDING;
  const summary = readable(row.aiSummary);
  const aiText = aiTextOf(row);
  // Разбор по заявленному виду подписан видом: это ответ на вопрос
  // заявителя, а summary — ответ той головы, которая отработала первой.
  const chosen = readable(row.checks?.[row.typeSlug]?.explanation ?? null);
  // Общий вывод показываем, только если он не повторяет главный текст:
  // модель часто пишет одно и то же дважды, с разницей в хвосте фразы.
  const general = summary && !(aiText && sameGist(summary, aiText)) ? summary : null;

  if (!aiText && !general && !row.claim && !row.aiExtractedText && !row.aiError && !row.law) {
    return null;
  }

  return (
    // Открыт сразу: разбор — первое, что нужно проверяющему, и раньше его
    // приходилось разворачивать на каждой карточке. Свернуть можно.
    <details open className="reasoning">
      <summary>Разбор ИИ</summary>

      {/* Почему разбор неполный — первым: если ссылку не открыли, всё ниже
          сделано по одному пересказу заявителя, и знать это надо раньше,
          чем читать вывод. */}
      {row.aiError ? <p className="warn">{aiProblem(row.aiError)}</p> : null}

      {/* Что модель списала со снимка. Когда картинка есть, вердикт вынесен
          по этому тексту, а не по словам заявителя, и сверять надо его. */}
      {row.aiExtractedText ? (
        <>
          <p>
            <i>Со снимка прочитано:</i>
          </p>
          <Marked text={row.aiExtractedText} markers={row.markers} />
        </>
      ) : null}

      {/*
        Главный текст разбора. У ждущего проверки он сразу поле для правки:
        раньше тот же текст стоял дважды — здесь для чтения и ниже в форме
        для правки, и карточка была вдвое длиннее. Поле принадлежит форме
        решения (атрибут form) и сохраняется её кнопками. У решённого текст
        здесь для чтения, а поле — в «Изменить решение».
      */}
      {aiText && !decided ? (
        <p>
          <label htmlFor={`ai-${row.id}`}>
            {chosen ? `Что ИИ пишет про «${typeName(row.typeSlug)}»` : "Вывод ИИ"}
            <span className="note"> — можно поправить, сохранится вместе с решением</span>
          </label>
          <input type="hidden" name="aiTextWas" value={aiText} form={formId(row)} />
          <textarea
            id={`ai-${row.id}`}
            name="aiText"
            rows={3}
            cols={70}
            defaultValue={aiText}
            form={formId(row)}
          />
        </p>
      ) : aiText ? (
        <p>
          <i>{chosen ? `${typeName(row.typeSlug)}:` : "Вывод ИИ:"}</i> {aiText}
        </p>
      ) : null}

      {general ? (
        <p>
          <i>Общий вывод ИИ:</i> {general}
        </p>
      ) : null}

      {/* За что зацепилась модель. Одной строкой: в тексте выше эти же
          слова уже подсвечены, отдельный столбец их только повторял. */}
      {row.markers.length ? (
        <p>
          <i>ИИ обратил внимание на:</i>{" "}
          {row.markers.map((marker) => `«${marker}»`).join(", ")}
        </p>
      ) : null}

      {/*
        Статья закона. Показываем только здесь, а не заявителю и не на
        опубликованной странице: справочник статей пока черновой, и до
        подписи юриста это сведение для проверяющего, а не для публики.
      */}
      {/* Врезкой, а не сплошным красным жирным: абзац такого текста
          читался с трудом. Выделена только сама статья. */}
      {row.law ? (
        <p className="warn">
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

const formId = (row: ReportRow) => `decide-${row.id}`;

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
function Decide({ row, filter }: { row: ReportRow; filter: Filter }) {
  const decided = row.status !== REPORT_STATUS.PENDING;
  const approved = row.status === REPORT_STATUS.APPROVED;
  const rejected = row.status === REPORT_STATUS.REJECTED;
  const aiText = aiTextOf(row);

  // Что стоит сейчас — чтобы сказать это словами в пустом пункте списка.
  // «как решил ИИ» не отвечало на вопрос «а как он решил»: чтобы узнать,
  // приходилось поднимать глаза в шапку карточки.
  const aiName =
    row.aiVerdict === null
      ? "оценки нет"
      : row.aiVerdict === "unclear"
        ? "не является нарушением"
        : typeName(row.aiVerdict);

  /*
    Кнопки — словами о том, что будет. «Подтвердить» не говорило, что дело
    уйдёт на сайт, а «Сохранить как подтверждённое» у опубликованного
    читалось как ещё одно решение. Главная кнопка — та, что оставляет дело
    как есть и сохраняет правку; смена решения — второй.
  */
  const approveButton = (
    <button type="submit" className={rejected ? undefined : "primary"} formAction={approveReport}>
      {approved ? "Сохранить изменения" : "Подтвердить и опубликовать"}
    </button>
  );
  const rejectButton = (
    <button type="submit" className={rejected ? "primary" : undefined} formAction={rejectReport}>
      {rejected ? "Сохранить изменения" : approved ? "Отклонить и снять с сайта" : "Отклонить"}
    </button>
  );

  return (
    <footer>
      <form id={formId(row)}>
        {/* Enter в однострочном поле нажимает первую кнопку формы — а это
            «Подтвердить и опубликовать». Первой ставим выключенную: по
            правилам HTML форма тогда по Enter не отправляется вовсе. */}
        <button type="submit" disabled hidden style={{ display: "none" }} />
        <input type="hidden" name="id" value={row.id} />
        {/* Куда вернуться после сохранения: в тот же список и поиск. */}
        <input type="hidden" name="listStatus" value={String(filter.status)} />
        <input type="hidden" name="listQuery" value={filter.query} />

        {/* Три коротких поля — одной строкой: раньше каждое занимало
            свою, и форма была длиннее самого сообщения. */}
        <div className="fields">
          <p>
            <label htmlFor={`verdict-${row.id}`}>Вид нарушения</label>
            <select
              id={`verdict-${row.id}`}
              name="verdict"
              defaultValue={row.reviewVerdict ?? ""}
            >
              {/* Пустой пункт — не «ничего», а «оставить как решила модель».
                  Без него правка вердикта стала бы обязательной на каждом
                  сообщении, включая те, где с моделью и так согласны. */}
              <option value="">как у ИИ: {aiName}</option>
              <option value="unclear">не является нарушением</option>
              {VIOLATION_SLUGS.map((slug) => (
                <option key={slug} value={slug}>
                  {typeName(slug)}
                </option>
              ))}
            </select>
          </p>

          <p>
            <label htmlFor={`confidence-${row.id}`}>Уверенность, %</label>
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
          </p>

          <p>
            <label htmlFor={`region-${row.id}`}>Область</label>
            <select
              id={`region-${row.id}`}
              name="region"
              defaultValue={row.regionCode ?? ""}
            >
              <option value="">не указана — не будет на карте</option>
              {KG_REGIONS.map((region) => (
                <option key={region.code} value={region.code}>
                  {region.name.ru}
                </option>
              ))}
            </select>
          </p>
        </div>

        <p>
          <label htmlFor={`headline-${row.id}`}>
            Заголовок случая <span className="note">— виден всем на сайте</span>
          </label>
          <input
            id={`headline-${row.id}`}
            type="text"
            name="headline"
            size={60}
            defaultValue={row.headline ?? ""}
            placeholder="Что произошло, одной строкой"
          />
        </p>

        {/* Рассказа нет — и править для сайта нечего. key — чтобы после
            сохранения поле и подсказка под ним начинали с нового текста. */}
        {row.story ? (
          <PublicComment
            key={row.publicStory ?? row.story}
            id={`public-${row.id}`}
            text={row.publicStory ?? row.story}
          />
        ) : null}

        {/* Текст ИИ у решённого правится здесь, в «Изменить решение». У
            ждущего поле стоит прямо в «Разборе ИИ» выше и относится к этой
            же форме. Модель пишет то коряво, то мимо сути; поправленное
            видят заявитель и все на странице случая вместо её варианта. */}
        {aiText && decided ? (
          <p>
            <label htmlFor={`ai-${row.id}`}>
              Разбор ИИ <span className="note">— можно поправить</span>
            </label>
            <input type="hidden" name="aiTextWas" value={aiText} />
            <textarea id={`ai-${row.id}`} name="aiText" rows={4} cols={70} defaultValue={aiText} />
          </p>
        ) : null}

        <p>
          <label htmlFor={`note-${row.id}`}>
            Экспертное пояснение{" "}
            <span className="note">— видят заявитель и, после публикации, все на сайте</span>
          </label>
          {/* Одно поле вместо двух («пояснение» и «заметка»): по сути это
              одно и то же — слово эксперта о случае. В поле сразу стоит то,
              что было написано раньше в обоих. */}
          <textarea
            id={`note-${row.id}`}
            name="note"
            rows={3}
            cols={70}
            defaultValue={[...new Set([row.reviewSummary, row.moderatorComment].filter(Boolean))].join("\n\n")}
          />
        </p>

        {/*
          Подтверждение выделено, отказ стоит рядом обычной кнопкой, а возврат
          в очередь отбит отдельной строкой — он не про решение, а про откат.
          У отклонённого главная — «Сохранить изменения», то есть отказ.
        */}
        <p className="actions">
          {rejected ? (
            <>
              {rejectButton}
              {approveButton}
            </>
          ) : (
            <>
              {approveButton}
              {rejectButton}
            </>
          )}
        </p>

        {/* Отдельной строкой, а не третьей кнопкой в ряду: возврат правки в
            полях не сохраняет — он про статус. Стоял рядом с решениями, и
            нажимался вместо «Сохранить». */}
        {decided ? (
          <p className="undo">
            <button type="submit" formAction={reopenReport}>
              Вернуть в очередь
            </button>{" "}
            <span className="note">
              {approved ? "снимет с сайта; " : ""}правки в полях не сохранятся
            </span>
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

/** Говорят ли два текста одно и то же: один целиком входит в другой. */
function sameGist(a: string, b: string): boolean {
  const norm = (text: string) =>
    text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const x = norm(a);
  const y = norm(b);
  return x.includes(y) || y.includes(x);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
