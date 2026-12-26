import { NextResponse, type NextRequest } from "next/server";
import { Readable } from "node:stream";

import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { ATTACHMENT_KIND, isStaff, REPORT_STATUS } from "@/lib/enums";
import { publicCopy } from "@/server/redact";
import { read } from "@/server/storage";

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
*/

export async function GET(request: NextRequest, { params }: Params) {
  const { id } = await params;

  const file = await db.attachment.findUnique({
    where: { id },
    select: {
      key: true,
      kind: true,
      mime: true,
      size: true,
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
    return send(read(file.key), file.mime, file.size, "private, no-store");
  }

  // Посетителю (и предпросмотру) у снимка — только разобранная версия.
  // Оригиналом уходит только то, что точно видео: всё незнакомое — как снимок.
  const cache = published && !insider ? PUBLIC : "private, no-store";
  if (file.kind !== ATTACHMENT_KIND.VIDEO) {
    const key = await publicCopy(id);
    if (!key) return new NextResponse(null, { status: 404 });
    return send(read(key), "image/jpeg", null, cache);
  }

  return send(read(file.key), file.mime, file.size, cache);
}

const PUBLIC = "public, max-age=3600";

function send(
  body: ReturnType<typeof read>,
  type: string,
  size: number | null,
  cache: string,
): NextResponse {
  // Node отдаёт свой ReadableStream, а Response ждёт браузерный. Это один
  // и тот же поток, расходятся только описания типов.
  const stream = Readable.toWeb(body) as unknown as ReadableStream;
  return new NextResponse(stream, {
    headers: {
      "Content-Type": type,
      ...(size ? { "Content-Length": String(size) } : {}),
      "Cache-Control": cache,
      // Браузер не должен угадывать тип сам: угаданный HTML он выполнит.
      "X-Content-Type-Options": "nosniff",
    },
  });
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
