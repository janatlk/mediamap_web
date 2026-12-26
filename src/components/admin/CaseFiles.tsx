import { toggleAttachment } from "@/server/moderation-actions";
import { ATTACHMENT_KIND } from "@/lib/enums";
import { parseBoxes } from "@/server/redact";
import RedactEditor from "./RedactEditor";

/*
  Приложенные файлы в панели — со снимком и решением по каждому.

  Отдельный компонент, а не общий с сайтом: на сайте показывают только то,
  что уже открыто, а здесь надо видеть всё и решать. Смешивать эти два
  случая в одном месте значило бы держать в компоненте флаг «мы в панели»,
  а с ним и риск однажды показать наружу то, что для проверяющего.

  Снимок показываем крупно намеренно. Решение «открыть файл всему свету»
  нельзя принимать по имени файла: имя ничего не говорит о том, попал ли в
  кадр номер телефона заявителя.
*/

type File = {
  id: string;
  kind: string;
  name: string;
  mime: string;
  public: boolean;
  /** Расшифровка QR-кода со снимка. Пусто — кода нет или ещё не смотрели. */
  qrSummary: string | null;
  /** Размытие личных данных: JSON-список прямоугольников, см. redact.ts. */
  redactBoxes: string | null;
  redactBy: string | null;
  redactedAt: Date | null;
};

export default function CaseFiles({ items }: { items: File[] }) {
  if (items.length === 0) return null;

  return (
    <section>
      <h3>Приложено</h3>

      <ul>
        {items.map((file) => (
          <li key={file.id}>
            {file.kind === ATTACHMENT_KIND.VIDEO ? (
              <video src={`/api/attachments/${file.id}`} controls preload="none" />
            ) : (
              // Снимок — сразу в редакторе размытия: решение «показать на
              // сайте» принимают, глядя на то, что закроется, а не на
              // оригинал (декабрь 2026).
              //
              // key меняется с каждым разбором: редактор помнит рамки у
              // себя, и без этого после «Найти заново» показывал бы старые,
              // а «Сохранить» записало бы их поверх новых.
              <RedactEditor
                key={file.redactedAt?.getTime() ?? "new"}
                id={file.id}
                name={file.name}
                boxes={parseBoxes(file.redactBoxes)}
                by={file.redactBy}
              />
            )}

            {/* Код на снимке — то, чего не видно глазами. Пишем словами и
                рядом со снимком: проверяющему незачем наводить телефон на
                код из чужого сообщения, чтобы узнать, куда тот ведёт. */}
            {file.qrSummary ? (
              <p className="error">
                <strong>QR-код на снимке.</strong> {file.qrSummary}
                <br />
                <span className="note">
                  Ссылку прошёл сервис, без браузера. Сканировать код самому
                  не нужно.
                </span>
              </p>
            ) : null}

            <p>
              <span className={`badge ${file.public ? "approved" : "rejected"}`}>
                {file.public ? "на сайте" : "скрыт"}
              </span>{" "}
              <span className="id">{file.name}</span>
            </p>

            <form>
              <input type="hidden" name="id" value={file.id} />
              <button type="submit" formAction={toggleAttachment}>
                {file.public ? "Убрать с сайта" : "Показать на сайте"}
              </button>{" "}
              <span className="note">
                {file.public
                  ? file.kind === ATTACHMENT_KIND.IMAGE
                    ? "виден всем на странице случая — размытой копией"
                    : "виден всем на странице случая"
                  : "виден только вам и заявителю"}
              </span>
            </form>
          </li>
        ))}
      </ul>
    </section>
  );
}
