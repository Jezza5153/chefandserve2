/** Fills every table of the real schema, so a test sees what happens to all of them. */
import { getTableColumns, is } from "drizzle-orm";
import { getTableConfig, PgTable, type PgColumn } from "drizzle-orm/pg-core";

import { db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";

export const tables = Object.values<unknown>(schema).filter((t): t is PgTable => is(t, PgTable));
export const nameOf = (table: PgTable) => getTableConfig(table).name;
const links = (table: PgTable) =>
  getTableConfig(table).foreignKeys.map((k) => ({
    column: k.reference().columns[0]!.name,
    to: nameOf(k.reference().foreignTable as PgTable),
  }));

/** Parents before children. */
function inOrder(): PgTable[] {
  const done = new Set<string>();
  const order: PgTable[] = [];
  while (order.length < tables.length) {
    const next = tables.filter((t) => !done.has(nameOf(t)) && links(t).every((l) => l.to === nameOf(t) || done.has(l.to)));
    if (next.length === 0) throw new Error("Tables point at each other in a circle");
    for (const t of next) {
      done.add(nameOf(t));
      order.push(t);
    }
  }
  return order;
}

type Row = Record<string, unknown>;
type Fill = {
  /** Free text for this column. */
  text: (table: string, column: string) => string;
  /** Values that matter, by table name and then by column key. */
  set: Record<string, Row>;
};

/** These name exactly one piece of work, or one person. */
const ONE_SOURCE: Fill["set"] = {
  payroll_batch_lines: { expenseClaimId: null, correctionId: null },
  chef_invoice_items: { expenseClaimId: null, correctionId: null },
  dossier_notes: { clientId: null },
};

/** One row in every table, all linked to each other. Returns the rows by table name. */
export async function fillEveryTable({ text, set }: Fill): Promise<Record<string, Row>> {
  const rows: Record<string, Row> = {};
  for (const table of inOrder()) {
    const name = nameOf(table);
    const own = { ...ONE_SOURCE[name], ...set[name] };
    const to = new Map(links(table).map((l) => [l.column, l.to]));
    const { indexes, primaryKeys } = getTableConfig(table);
    const unique = new Set([
      ...indexes.filter((i) => i.config.unique).flatMap((i) => i.config.columns.map((c) => ("name" in c ? String(c.name) : ""))),
      ...primaryKeys.flatMap((k) => k.columns.map((c) => c.name)),
    ]);
    const values: Row = {};
    for (const [key, column] of Object.entries(getTableColumns(table)) as [string, PgColumn][]) {
      if (key in own) values[key] = own[key];
      else if (to.has(column.name)) {
        const parent = rows[to.get(column.name)!];
        if (parent) values[key] = parent.id ?? parent.key;
      } else values[key] = valueFor(column, text(name, column.name), column.primary || column.isUnique || unique.has(column.name));
    }
    try {
      const [row] = await db.insert(table).values(values).returning();
      rows[name] = row as Row;
    } catch (e) {
      throw new Error(`No row for ${name}: ${(e as Error).message}`);
    }
  }
  return rows;
}

let day = 0;
function valueFor(column: PgColumn, text: string, unique: boolean): unknown {
  const later = /end/.test(column.name);
  if (column.enumValues?.length) {
    return column.getSQLType().endsWith("[]") ? [column.enumValues[0]] : column.enumValues[0];
  }
  if (column.getSQLType().endsWith("[]")) return column.getSQLType() === "text[]" ? [text] : [1];
  switch (column.getSQLType()) {
    case "uuid":
      return crypto.randomUUID();
    case "text":
      return unique ? crypto.randomUUID() : text;
    case "jsonb":
      return { text, "in a list": [`regel 1\n${text}`] };
    case "boolean":
      return true;
    case "date":
      return unique ? new Date(Date.UTC(2020, 0, ++day)).toISOString().slice(0, 10) : "2026-10-12";
    case "time":
      return "10:00";
    default:
      if (/timestamp/.test(column.getSQLType())) return new Date(later ? "2026-10-12T16:00:00Z" : "2026-10-12T08:00:00Z");
      if (/^numeric/.test(column.getSQLType())) return "1.0";
      if (/^integer|bigint/.test(column.getSQLType())) return 1;
      throw new Error(`No value for a ${column.getSQLType()}`);
  }
}
