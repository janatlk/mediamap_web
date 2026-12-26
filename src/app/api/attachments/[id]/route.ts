import { stat } from "node:fs/promises";

import { NextResponse, type NextRequest } from "next/server";

import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { ATTACHMENT_KIND, isStaff, REPORT_STATUS } from "@/lib/enums";
import { PRIVATE_CACHE, PUBLIC_CACHE, sendFile } from "@/server/fund-send";
import { publicCopy } from "@/server/redact";
import { filePath } from "@/server/storage";

/*
  Раздача приложенных файлов.

  Из public их раздавал бы сам Next, никого не спрашивая, — и снимок из
  ещё не рассмотренного сообщения был бы открыт любому, кто угадает адрес.
  Поэтому файлы лежат вне public, а решение принимается здесь.

  Кому можно:
    * сотруднику — всегда, он их и проверяет;
    * всем — если случай опубликован И файл отмечен как публичный;
    * подавшему — по личному ключу в ?t=, тому же, что открывает страницу
      «сообщение принято». Другого способа узнать себя у него нет: имени и
      почты мы не спрашивали.

  Про отметку отдельно. Раньше публичным файл делал один статус случая: как
  только его подтверждали, снимок открывался всякому, кто знает адрес.
  Ссылок на него нигде не стояло, и это выглядело безопасным — но «никто не
  догадается» защитой не является, а на снимке переписки бывает имя и
  телефон заявителя. Теперь мало подтвердить случай: файл должен быть
  отмечен человеком поимённо.

  Чужому отвечаем 404, а не 403: «здесь есть файл, но вам нельзя» — это
  тоже ответ, и по нему можно перебором составить список сообщений.
*/

type Params = { params: Promise<{ id: string }> };

/*
  Размытие (декабрь 2026). Посетителю снимок отдаётся только размытой копией
  — без имён, ников, аватарок и лиц (см. src/server/redact.ts). Оригинал
  видят сотрудник и сам заявитель по личному ключу. ?v=public отдаёт то же,
  что видит посетитель, и сотруднику — панель так показывает предпросмотр.

  Снимок, который ещё не разбирали на личные данные, наружу не отдаётся
  вовсе: лучше пустое место на странице, чем чьё-то имя. То же, если копии
  нет и сделать её не вышло: в оригинале остаются EXIF и координаты съёмки,
  даже когда размывать на нём нечего.

  Видео не размываем, но правило то же: посетителю — копия без метаданных
  (в них координаты съёмки), а не вышла копия — 404.
*/

export async function GET(request: NextRequest, { params }: Params) {
  const { id } = await params;

  const file = await db.attachment.findUnique({
    where: { id },
    select: {
      key: true,
      kind: true,
      mime: true,
      public: true,
      report: { select: { status: true, receiptToken: true } },
    },
  });

  if (!file) return new NextResponse(null, { status: 404 });

  const published = file.public && file.report.status === REPORT_STATUS.APPROVED;
  const insider = (await isStaffRequest()) || hasReceipt(request, file);
  const wantsPublic = request.nextUrl.searchParams.get("v") === "public";

  if (!published && !insider) return new NextResponse(null, { status: 404 });

  // Своим — оригинал, если они не просят посмотреть глазами посетителя.
  if (insider && !wantsPublic) {
    return send(request, file.key, file.mime, PRIVATE_CACHE);
  }

  // Посетителю (и предпросмотру) — только копия, оригинал не уходит никогда.
  const key = await publicCopy(id);
  if (!key) return new NextResponse(null, { status: 404 });

  // Копия видео — в том же контейнере, что оригинал; копия снимка — всегда JPEG.
  const type = file.kind === ATTACHMENT_KIND.VIDEO ? file.mime : "image/jpeg";
  return send(request, key, type, published && !insider ? PUBLIC_CACHE : PRIVATE_CACHE);
}

/** Отдаёт файл из хранилища, по запросу — кусками: без Range видео на айфоне не играет. */
async function send(request: NextRequest, key: string, type: string, cache: string) {
  const file = await stat(filePath(key)).catch(() => null);
  if (!file) return new NextResponse(null, { status: 404 });
  return sendFile({ key, type, size: file.size, range: request.headers.get("range"), cache });
}

function hasReceipt(
  request: NextRequest,
  file: { report: { receiptToken: string | null } },
): boolean {
  const token = request.nextUrl.searchParams.get("t");
  return Boolean(token && file.report.receiptToken && token === file.report.receiptToken);
}

async function isStaffRequest(): Promise<boolean> {
  const user = await currentUser();
  return user !== null && isStaff(user.role);
}
