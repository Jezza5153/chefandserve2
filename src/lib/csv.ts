/**
 * Every CSV this app makes, in the form Excel opens right with Dutch settings: semicolon
 * between cells, comma in numbers, UTF-8 with BOM.
 */
import { NextResponse } from "next/server";

/** An amount goes in as `{ cents }`, never as text: text that starts with a minus gets a quote. */
export type CsvValue = string | number | { cents: number } | null | undefined;

/** Excel runs a cell that starts like this as a formula. Names and notes come from public forms. */
const FORMULA_START = /^[=+\-@\t\r\n]/;

export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return (value.cents / 100).toFixed(2).replace(".", ",");
  if (typeof value === "number") return String(value).replace(".", ",");
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return /[;,"\t\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(header: string[], rows: CsvValue[][]): string {
  return "\uFEFF" + [header, ...rows].map((row) => row.map(csvCell).join(";") + "\r\n").join("");
}

export function csvDownload(filename: string, header: string[], rows: CsvValue[][]): NextResponse {
  return new NextResponse(toCsv(header, rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
