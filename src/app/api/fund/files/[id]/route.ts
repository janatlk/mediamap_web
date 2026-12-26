import { NextResponse, type NextRequest } from "next/server";

import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { canEditContent } from "@/lib/enums";
import { FUND_KIND } from "@/lib/fund-rules";
import { publicFile } from "@/server/fund";
import { PRIVATE_CACHE, PUBLIC_CACHE, sendFile } from "@/server/fund-send";

/*
  Файлы проектов фонда.

  Файл опубликованного проекта видят все — так решил фонд. Файл черновика —
  только редактор: он смотрит, как проект будет выглядеть, до публикации.

  ?v=preview и ?v=thumb — уменьшенные копии фотографии (у видео preview —
  кадр-обложка). Без параметра — сам файл: видео играет во вкладке,
  остальное скачивается под своим именем.

  Фото и видео посетитель получает копией без метаданных: в оригинале с
  телефона записано, где снимали. Оригинал отдаётся только редактору. Не
  вышла копия — 404.
*/

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const file = await db.fundFile.findUnique({
    where: { id },
    include: { project: { select: { published: true } } },
  });
  if (!file) return new NextResponse(null, { status: 404 });

  const published = file.project.published;
  const user = await currentUser();
  const editor = user !== null && canEditContent(user.role);
  if (!published && !editor) return new NextResponse(null, { status: 404 });
  // Ответ редактору может быть оригиналом — в общий кэш ему нельзя.
  const cache = editor ? PRIVATE_CACHE : PUBLIC_CACHE;

  const variant = request.nextUrl.searchParams.get("v");
  if (variant === "preview" || variant === "thumb") {
    const key = variant === "preview" ? file.previewKey : file.thumbKey;
    if (!key) return new NextResponse(null, { status: 404 });
    return sendFile({ key, type: "image/webp", cache });
  }

  const sent = editor ? file : await publicFile(file);
  if (!sent) return new NextResponse(null, { status: 404 });

  return sendFile({
    key: sent.key,
    type: sent.mime,
    size: sent.size,
    range: request.headers.get("range"),
    cache,
    download: file.kind === FUND_KIND.VIDEO && !request.nextUrl.searchParams.has("download")
      ? undefined
      : sent.name,
  });
}
