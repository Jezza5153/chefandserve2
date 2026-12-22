/**
 * Takes one run of the import out again. Through the screens it cannot be done quietly:
 * cancelling a shift there mails the chef and the client.
 *
 * Only what still stands as the run left it is removed. What somebody worked on since stays
 * and is named, and so are rows the run changed but did not make.
 */
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";

import { recordAuditCore } from "@/lib/audit";
import { auditLog, externalRefs, placements, shiftHours, shifts } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { inWords, type Meta } from "@/lib/domain/old-system-import";
import { OLD_SYSTEM } from "@/lib/domain/old-system-match";
import { recomputeShiftStatus } from "@/lib/domain/shift-status";

type Table = "shift_hours" | "placements" | "shifts";
// Only `id` and the row as a whole are read here, so one type will do.
const TABLES = { shift_hours: shiftHours, placements, shifts } as unknown as Record<Table, typeof shifts>;
const KIND: Record<string, Table | undefined> = { shift_hours: "shift_hours", placement: "placements", shift: "shifts" };
const LABEL: Record<Table, string> = { shift_hours: "uren", placements: "chef op dienst", shifts: "dienst" };

export type UndoReport = {
  /** How many rows go, per kind. */
  removed: Record<string, number>;
  /** Rows of this run that stay, and why. */
  kept: string[];
  /** Rows that were there before and were changed by this run, with their old values. */
  changed: string[];
};

/** Rows of `table` that another row in the database still points at. */
async function pointedAt(tx: TxConn, table: Table, ids: string[], going: Set<string>): Promise<Set<string>> {
  const { rows: links } = await tx.execute<{ from: string; column: string }>(sql`
    select c.conrelid::regclass::text as "from", a.attname as "column"
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = ${table}::regclass`);
  const busy = new Set<string>();
  for (const link of links) {
    const { rows } = await tx.execute<{ id: string | null; own: string | null }>(sql`
      select ${sql.identifier(link.column)}::text as id, to_jsonb(t)->>'id' as own from ${sql.identifier(link.from)} t
      where ${inArray(sql`${sql.identifier(link.column)}::text`, ids)}`);
    for (const row of rows) if (row.id && !going.has(row.own ?? "")) busy.add(row.id);
  }
  return busy;
}

export async function undoImport({ run, execute }: { run: string; execute: boolean }): Promise<UndoReport> {
  return withTx(async (tx) => {
    const refs = await tx
      .select({ id: externalRefs.id, kind: externalRefs.entityType, entityId: externalRefs.entityId, number: externalRefs.externalId, meta: externalRefs.metaJson })
      .from(externalRefs)
      .where(and(eq(externalRefs.provider, OLD_SYSTEM), sql`${externalRefs.metaJson}->>'run' = ${run}`));
    const report: UndoReport = { removed: {}, kept: [], changed: [] };
    const going = new Set<string>();
    const drafts: { id: string; meta: Meta }[] = [];

    // Hours first: a placement can go when its hours go, and a shift when its placements go.
    for (const table of ["shift_hours", "placements", "shifts"] as const) {
      const mine = refs.filter((r) => KIND[r.kind] === table);
      if (!mine.length) continue;
      const ids = mine.map((r) => r.entityId);
      const rows = await tx.select().from(TABLES[table]).where(inArray(TABLES[table].id, ids)).for("update");
      const here = new Map(rows.map((row) => [row.id, row as Record<string, unknown>]));
      const inUse = await pointedAt(tx, table, ids, going);
      // Not everything somebody can change is in the values below. The import itself is nobody.
      const byPerson = await tx
        .selectDistinct({ id: auditLog.resourceId })
        .from(auditLog)
        .where(and(inArray(auditLog.resourceId, ids), isNotNull(auditLog.userId)));
      const edited = new Set(byPerson.map((r) => r.id));
      for (const ref of mine) {
        const row = here.get(ref.entityId);
        const meta = ref.meta as Meta;
        const differs = row && Object.entries(meta.values).some(([key, value]) => {
          const now = row[key];
          return (now instanceof Date ? now.toISOString() : (now ?? null)) !== (value ?? null);
        });
        const moved = row && !UNTOUCHED[table].includes(String(row.status));
        if (differs || moved || edited.has(ref.entityId) || inUse.has(ref.entityId)) {
          report.kept.push(`${LABEL[table]} ${ref.number}: ${inUse.has(ref.entityId) ? "er hangt hier al iets aan" : "hier intussen veranderd"}`);
        } else {
          going.add(ref.entityId);
          if (table === "shift_hours" && meta.draft) drafts.push({ id: ref.entityId, meta });
          report.removed[LABEL[table]] = (report.removed[LABEL[table]] ?? 0) + 1;
        }
      }
    }

    const edits = await tx
      .select({ resource: auditLog.resource, id: auditLog.resourceId, before: auditLog.before, after: auditLog.after })
      .from(auditLog)
      .where(and(sql`${auditLog.action} like '%.import_old_system'`, sql`${auditLog.after}->>'run' = ${run}`, sql`${auditLog.before} is not null`));
    for (const edit of edits.filter((e) => !going.has(e.id ?? ""))) {
      report.changed.push(`${LABEL[edit.resource as Table]} ${(edit.after as { number: string }).number}: was ${inWords(edit.before as object)}`);
    }
    if (!execute) return report;

    const pick = (kind: string) => refs.filter((r) => r.kind === kind && going.has(r.entityId)).map((r) => r.entityId);
    const [hourIds, placeIds, shiftIds] = [pick("shift_hours"), pick("placement"), pick("shift")];
    const touched = await tx
      .select({ shiftId: placements.shiftId, placementId: placements.id, hoursId: shiftHours.id })
      .from(placements)
      .leftJoin(shiftHours, eq(shiftHours.placementId, placements.id))
      .where(sql`${inArray(placements.id, placeIds)} or ${inArray(shiftHours.id, hourIds)}`);

    for (const { id, meta } of drafts) await tx.update(shiftHours).set(revive(meta.draft!)).where(eq(shiftHours.id, id));
    await tx.delete(shiftHours).where(inArray(shiftHours.id, hourIds.filter((id) => !drafts.some((d) => d.id === id))));
    // A chef who was still confirmed goes back to that: only then the job that finishes shifts makes concept hours.
    const reopen = refs.filter((r) => hourIds.includes(r.entityId) && (r.meta as Meta).wasConfirmed).map((r) => r.entityId);
    const reopenPlaces = touched.filter((t) => t.hoursId && reopen.includes(t.hoursId)).map((t) => t.placementId);
    await tx
      .update(placements)
      .set({ status: "confirmed", completedAt: null, updatedAt: new Date() })
      .where(inArray(placements.id, reopenPlaces));
    await tx.delete(placements).where(inArray(placements.id, placeIds));
    await tx.delete(shifts).where(inArray(shifts.id, shiftIds));
    // The numbers of clients and chefs that this run looked up go too: the link may be the mistake.
    const gone = refs.filter((r) => going.has(r.entityId) || !KIND[r.kind]).map((r) => r.id);
    await tx.delete(externalRefs).where(inArray(externalRefs.id, gone));
    for (const id of new Set(touched.map((t) => t.shiftId))) if (!shiftIds.includes(id)) await recomputeShiftStatus(id, tx);
    await recordAuditCore(
      { userId: null, action: "shifts.undo_import_old_system", resource: "shifts", resourceId: run, after: { removed: report.removed, kept: report.kept.length } },
      tx,
    );
    return report;
  });
}

/** The state in which the import leaves a row. Any other means that somebody went on with it. */
const UNTOUCHED: Record<Table, string[]> = {
  shift_hours: ["submitted"],
  placements: ["confirmed", "completed"],
  shifts: ["open", "filled", "completed"],
};

/** Dates in the kept notes are text. */
const revive = (values: object) =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [key, /At$/.test(key) ? new Date(value as string) : value]));
