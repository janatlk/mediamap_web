import ExcelJS from "exceljs";

import { db } from "@/lib/db";
import { LANGUAGE_NAME, type Language } from "@/lib/collect/language";
import { latestCategories, type LoadedRecord } from "./records";

/*
  Выгрузка в CSV и XLSX.

  Колонки — поля из таблицы «Состав данных публикации» ТЗ, с теми же
  именами: выгрузку будут склеивать с другими наборами, и имена полей там
  важнее красивых подписей. Категории — последней оценкой эксперта, именами,
  а не номерами.

  CSV пишется с BOM: без него Excel открывает кириллицу кракозябрами.
*/

const COLUMNS = [
  "record_id", "source_id", "source_name", "external_id", "content_type", "url",
  "published_at", "collected_at", "text_original", "text_normalized", "language",
  "language_confidence", "author_label", "metrics", "media", "parent_record_id",
  "query_id", "project_id", "processing_status", "duplicate_of", "categories",
  "annotations_count",
] as const;

async function categoryNames(): Promise<Map<number, string>> {
  const rows = await db.collectCategory.findMany({ select: { id: true, name: true, parentId: true } });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return new Map(
    rows.map((row) => {
      const parent = row.parentId ? byId.get(row.parentId) : undefined;
      return [row.id, parent ? `${parent.name} / ${row.name}` : row.name];
    }),
  );
}

function toRow(record: LoadedRecord, names: Map<number, string>): (string | number)[] {
  const iso = (date: Date | null) => (date ? date.toISOString() : "");
  return [
    record.id,
    record.sourceId,
    record.source.name,
    record.externalId,
    record.contentType,
    record.url,
    iso(record.publishedAt),
    iso(record.collectedAt),
    record.textOriginal,
    record.textNormalized,
    LANGUAGE_NAME[record.language as Language] ?? record.language,
    record.languageConfidence,
    record.authorLabel ?? "",
    record.metrics ?? "",
    record.media ?? "",
    record.parentId ?? "",
    record.queryId ?? "",
    record.projectId,
    record.status,
    record.duplicateOfId ?? "",
    latestCategories(record.annotations).map((id) => names.get(id) ?? String(id)).join("; "),
    record.annotations.length,
  ];
}

const csvCell = (value: string | number) => {
  const text = String(value);
  return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export async function toCsv(records: LoadedRecord[]): Promise<Buffer> {
  const names = await categoryNames();
  const lines = [COLUMNS.join(","), ...records.map((record) => toRow(record, names).map(csvCell).join(","))];
  return Buffer.from(`﻿${lines.join("\r\n")}\r\n`, "utf-8");
}

export async function toXlsx(records: LoadedRecord[]): Promise<Buffer> {
  const names = await categoryNames();
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("records");

  sheet.addRow([...COLUMNS]);
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  for (const record of records) sheet.addRow(toRow(record, names));

  sheet.getColumn(9).width = 70;
  sheet.getColumn(9).alignment = { wrapText: true, vertical: "top" };
  sheet.getColumn(6).width = 40;

  return Buffer.from(await book.xlsx.writeBuffer());
}
