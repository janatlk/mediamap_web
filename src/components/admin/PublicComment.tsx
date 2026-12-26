"use client";

import { useState } from "react";

import { findPersonalData, type PersonalKind } from "@/lib/personal-data";

/*
  Рассказ заявителя в том виде, в каком он выйдет на сайт.

  Исходный текст стоит в карточке выше и не меняется. Клиентский компонент
  ради подсказки: она должна гаснуть, когда проверяющий убрал номер, а не
  после сохранения — сохранение у нового дела и есть публикация.
*/

const KIND_NAME: Record<PersonalKind, string> = {
  phone: "телефон",
  email: "почта",
  card: "номер карты",
  handle: "имя в соцсети",
};

export default function PublicComment({ id, text }: { id: string; text: string }) {
  const [now, setNow] = useState(text);
  const found = findPersonalData(now);

  return (
    <div>
      <p>
        <label htmlFor={id}>
          Рассказ на сайте{" "}
          <span className="note">
            — уберите имя, телефон и другие личные данные заявителя. Исходный текст
            сохранится. Пустое поле — рассказ на сайте не показывать
          </span>
        </label>
        {/* С чем сравнивать при сохранении: поле не тронули — не пишем. */}
        <input type="hidden" name="publicCommentWas" value={text} />
        <textarea
          id={id}
          name="publicComment"
          rows={5}
          cols={70}
          defaultValue={text}
          onChange={(event) => setNow(event.target.value)}
          aria-describedby={`${id}-found`}
        />
      </p>
      <div id={`${id}-found`} role="status">
        {found.length > 0 ? (
          <p className="warn">
            <b>Похоже на личные данные:</b>{" "}
            {found.map((item, index) => (
              <span key={`${item.kind}-${item.text}`}>
                {index > 0 ? ", " : ""}
                {KIND_NAME[item.kind]} <mark>{item.text}</mark>
              </span>
            ))}
            . Проверьте, чьи они, прежде чем публиковать.
          </p>
        ) : null}
      </div>
    </div>
  );
}
