import { redirect } from "next/navigation";
import QRCode from "qrcode";

import CodeForm from "@/components/admin/CodeForm";
import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { open, seal } from "@/lib/secret-box";
import { newTotpSecret, otpauthUri } from "@/lib/totp";
import { signOut } from "@/server/auth-actions";

export const metadata = { title: "Код подтверждения" };
export const dynamic = "force-dynamic";

/*
  Второй шаг входа в панель.

  Если приложение ещё не подключено, здесь же его и подключают: выдаём
  секрет, показываем QR-код, первый верный код включает защиту. Секрет
  выдаётся один раз и хранится до подтверждения — иначе обновление
  страницы меняло бы QR, и уже отсканированный код переставал подходить.
*/
export default async function TwoFactorPage() {
  const user = await currentUser();
  if (!user) redirect("/admin/login");
  if (!user.staffPending) redirect("/admin");

  let setup: { qr: string; secret: string } | null = null;

  if (!user.totpEnabled) {
    const row = await db.user.findUnique({ where: { id: user.id }, select: { totpSecret: true } });
    let secret = row?.totpSecret ? open(row.totpSecret) : null;
    if (!secret) {
      secret = newTotpSecret();
      await db.user.update({ where: { id: user.id }, data: { totpSecret: seal(secret) } });
    }
    const qr = await QRCode.toString(otpauthUri(secret, user.email), {
      type: "svg",
      margin: 1,
      width: 220,
    });
    setup = { qr, secret: secret.replace(/(.{4})/g, "$1 ").trim() };
  }

  return (
    <div className="panel">
      <h1>{setup ? "Подключите код с телефона" : "Код с телефона"}</h1>

      {setup ? (
        <>
          <p>
            Вход в панель защищён вторым шагом: кроме пароля нужен код из приложения
            на телефоне. Это нужно один раз и занимает минуту.
          </p>
          <ol>
            <li>
              Установите на телефон приложение для кодов: Google Authenticator,
              Microsoft Authenticator или Яндекс Ключ.
            </li>
            <li>В приложении нажмите «+» и отсканируйте этот QR-код.</li>
          </ol>
          <div
            style={{ background: "#fff", display: "inline-block", padding: 8 }}
            dangerouslySetInnerHTML={{ __html: setup.qr }}
          />
          <p className="note">
            Не получается отсканировать — введите ключ вручную: <code>{setup.secret}</code>
          </p>
          <ol start={3}>
            <li>Введите шестизначный код, который показало приложение.</li>
          </ol>
        </>
      ) : (
        <p>Откройте приложение с кодами на телефоне и введите код для MediaMap.</p>
      )}

      <CodeForm />

      <p className="note">
        Потеряли телефон? Напишите разработчикам — они сбросят подключение, и вы
        подключите приложение заново.
      </p>
      <form action={signOut}>
        <button type="submit">Выйти</button>
      </form>
    </div>
  );
}
