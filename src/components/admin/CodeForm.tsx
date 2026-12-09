"use client";

import { useActionState, useEffect } from "react";
import { useFormStatus } from "react-dom";

import { submitCode, type CodeState } from "@/server/twofa-actions";

const MESSAGES: Record<string, string> = {
  empty: "Введите код из приложения",
  wrong: "Код не подошёл. Введите новый — он меняется каждые 30 секунд",
  wait: "Слишком много попыток. Подождите и попробуйте снова",
  nosecret: "Подключение не найдено. Обновите страницу",
};

function Submit() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending}>
      {pending ? "Проверяем…" : "Подтвердить"}
    </button>
  );
}

export default function CodeForm() {
  const [state, action] = useActionState<CodeState, FormData>(submitCode, {});

  // Полная загрузка, а не переход: макет панели с меню должен собраться заново.
  useEffect(() => {
    if (state.ok) window.location.assign("/admin");
  }, [state.ok]);

  return (
    <form action={action}>
      <p>
        <label htmlFor="code">Код</label>
        <br />
        <input
          id="code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,7}"
          maxLength={7}
          required
          autoFocus
          size={10}
        />
      </p>
      {state.error ? (
        <p className="warn">
          {MESSAGES[state.error]}
          {state.error === "wait" && state.seconds
            ? ` (${state.seconds < 60 ? `${state.seconds} с` : `${Math.ceil(state.seconds / 60)} мин`})`
            : null}
        </p>
      ) : null}
      <p>
        <Submit />
      </p>
    </form>
  );
}
