import { NextResponse, type NextRequest } from "next/server";

import { currentUser } from "@/lib/auth";
import { isStaff } from "@/lib/enums";
import { filtersFrom, loadOrdered, selectIds } from "@/server/collect/records";
import { toCsv, toXlsx } from "@/server/collect/export";

/*
  Выгрузка записей проекта.

  Два режима: всё, что подходит под фильтры страницы (те же параметры в
  адресе), или только отмеченные галочками (ids). Повторы в выгрузку не
  идут, если их не попросили явно.
*/

export const dynamic = "force-dynamic";

/** Потолок строк в одной выгрузке: Excel и браузер на большем начинают задыхаться. */
const MAX_ROWS = 50_000;

type Params = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Params) {
  const user = await currentUser();
  if (!user || user.staffPending || !isStaff(user.role)) {
    return new NextResponse("Нет доступа", { status: 403 });
  }

  const { id } = await params;
  const projectId = Number(id) || 0;
  const search = request.nextUrl.searchParams;
  const format = search.get("format") === "csv" ? "csv" : "xlsx";

  const picked = search
    .getAll("ids")
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0);

  let ids: number[];
  if (picked.length) {
    ids = picked;
  } else {
    const params: Record<string, string> = {};
    for (const [key, value] of search.entries()) params[key] = value;
    const selection = await selectIds(projectId, filtersFrom(params));
    if (selection.error) return new NextResponse(`Поиск не разобран: ${selection.error}`, { status: 400 });
    ids = selection.ids;
  }

  const records = (await loadOrdered(ids.slice(0, MAX_ROWS))).filter((record) => record.projectId === projectId);
  const body = format === "csv" ? await toCsv(records) : await toXlsx(records);
  const stamp = new Date().toISOString().slice(0, 10);

  return new NextResponse(new Uint8Array(body), {
    headers: {
      "Content-Type":
        format === "csv"
          ? "text/csv; charset=utf-8"
          : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="mediamap-collect-${projectId}-${stamp}.${format}"`,
      "Cache-Control": "no-store",
    },
  });
}
