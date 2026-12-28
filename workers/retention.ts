/**
 * retention worker — PR-AVG-3. The ONLY hard-purger in the system.
 *
 * Enforces the storage-limitation principle (AVG art. 5(1)(e)): soft-deleted
 * records are permanently removed once they pass their retention window — but
 * NEVER while a legal hold (fiscale bewaarplicht) attaches.
 *
 * THREE-STATE SAFETY GATE (both default to safe):
 *   RETENTION_ENABLED !== "true"     → log "disabled", exit (does nothing)
 *   else RETENTION_DRY_RUN !== "false" → DRY-RUN: report candidates, delete nothing
 *   else                              → LIVE: hard-delete + purge R2
 *
 * Only acts on what has a coded purge strategy here. The soft-deletable tables
 * (chef_documents, chefs, clients) also need a row in `retention_policies`; the
 * others have a standard period that such a row overrides. Everything else is
 * policy-documented only.
 *
 * Files go before the row does, because only the row knows where they are. A file that cannot be
 * deleted keeps its row: the next run tries again, and this one ends as failed, so that
 * /admin/system/health shows it.
 *
 * Run: `npx tsx workers/retention.ts`  (default → "disabled", exits 0)
 */

import { audit, log, sql } from "./_lib";
import { deleteR2Object, listR2Objects, workerR2Configured } from "./_r2";

const ENABLED = process.env.RETENTION_ENABLED === "true";
const DRY_RUN = process.env.RETENTION_DRY_RUN !== "false"; // default true (safe)

type Policy = { entity_type: string; retention_period: string };

/** People type the terms, and the database reads "7" as seven seconds: then this would throw away everything. */
const TERM = /^[1-9]\d* (day|week|mon|month|year)s?( [1-9]\d* (day|week|mon|month|year)s?)*$/i;

function getPeriod(policies: Policy[], entityType: string): string | null {
  const period = policies.find((p) => p.entity_type === entityType)?.retention_period.trim();
  if (period === undefined) return null;
  if (!TERM.test(period)) {
    throw new Error(`de bewaartermijn van ${entityType} is niet te lezen. Schrijf hem als "7 years" of "90 days". Daar en verder is niets opgeruimd.`);
  }
  return period;
}

/** How often something had to stay because a file of it is still in storage. */
let filesLeft = 0;

/** False: something is still in storage, so the row that knows the address has to stay. */
async function throwAway(keys: string[]): Promise<boolean> {
  let allGone = true;
  for (const key of keys) {
    try {
      await deleteR2Object(key);
    } catch (e) {
      allGone = false;
      // Not which file: a file name can hold the name of a person.
      log("retention: a file could not be deleted:", e instanceof Error ? e.message : e);
    }
  }
  return allGone;
}

/** Deleted in the app, and longer ago than the term ($1). */
const PAST_TERM = "deleted_at IS NOT NULL AND (deleted_at + $1::interval) < now()";

/**
 * Who can go for good, with everything that hangs on them.
 * `held`: what keeps `p`. The database refuses most of these too, but by then the files are gone. A new
 * table with a RESTRICT link goes on this list as well.
 * `papers`: the rows with a file of `p`; `others`: files of somebody else. Those stay, also when they
 * are in the folder of `p`.
 */
const PEOPLE = [
  {
    table: "chefs",
    held: [
      "SELECT 1 FROM shift_hours WHERE chef_id = p.id",
      "SELECT 1 FROM placements WHERE chef_id = p.id",
      "SELECT 1 FROM ratings WHERE chef_id = p.id",
      "SELECT 1 FROM chef_expense_claims WHERE chef_id = p.id",
      "SELECT 1 FROM chef_invoices WHERE chef_id = p.id",
      "SELECT 1 FROM betaalbatch_regels WHERE chef_id = p.id",
      // Belongs to the payroll administration, and the database would let it go along.
      "SELECT 1 FROM chef_vacation_requests WHERE chef_id = p.id AND kind = 'payout' AND status = 'approved'",
    ],
    papers: "SELECT r2_key FROM chef_documents WHERE chef_id = p.id",
    others: `SELECT r2_key FROM chef_documents WHERE chef_id <> p.id
      UNION ALL SELECT receipt_r2_key FROM chef_expense_claims UNION ALL SELECT invoice_r2_key FROM chef_invoices`,
  },
  {
    table: "clients",
    held: [
      "SELECT 1 FROM shift_hours WHERE client_id = p.id",
      "SELECT 1 FROM invoices WHERE client_id = p.id",
      "SELECT 1 FROM chef_expense_claims WHERE client_id = p.id",
      "SELECT 1 FROM ratings WHERE client_id = p.id",
      // The shifts go along with the client. Hours and ratings hold on to those as well, and need not name the client.
      `SELECT 1 FROM shifts s LEFT JOIN placements pl ON pl.shift_id = s.id
        WHERE s.client_id = p.id AND (
          EXISTS (SELECT 1 FROM shift_hours h WHERE h.shift_id = s.id OR h.placement_id = pl.id)
          OR EXISTS (SELECT 1 FROM ratings r WHERE r.placement_id = pl.id))`,
    ],
    papers: "SELECT r2_key FROM client_documents WHERE client_id = p.id",
    others: "SELECT r2_key FROM client_documents WHERE client_id <> p.id",
  },
];

/** Report PDFs of the assistant (src/lib/domain/privacy-files.ts). The link to one works for 24 hours. */
const REPORTS = { folder: "reports/", days: 2 };

async function main() {
  log("retention: starting");

  // ----- gate 1: enabled -----
  if (!ENABLED) {
    log("retention: RETENTION_ENABLED != 'true' → disabled, exiting (no changes)");
    return;
  }
  // ----- gate 2: dry-run vs live -----
  const mode = DRY_RUN ? "DRY-RUN (report only)" : "LIVE (will hard-delete)";
  log(`retention: ENABLED — mode=${mode}`);
  if (!DRY_RUN && !workerR2Configured()) {
    log("retention: WARNING — R2 not configured; whatever has a file stays, with its row.");
  }

  const policies = (await sql`SELECT entity_type, retention_period FROM retention_policies`) as Policy[];
  if (policies.length === 0) log("retention: no retention_policies rows → only what has a standard period");

  let totalCandidates = 0;
  let totalPurged = 0;

  // ===== strategy 1: chef_documents (soft-deleted bytes + rows) =====
  {
    const period = getPeriod(policies, "chef_documents");
    if (!period) {
      log("retention: no policy for chef_documents → skipping");
    } else {
      const docs = (await sql(`SELECT id, chef_id, type, r2_key FROM chef_documents WHERE ${PAST_TERM}`, [period])) as Array<{
        id: string;
        chef_id: string;
        type: string;
        r2_key: string;
      }>;
      totalCandidates += docs.length;
      log(`retention: chef_documents — ${docs.length} expired (period ${period})`);

      if (!DRY_RUN) {
        for (const d of docs) {
          if (!(await throwAway([d.r2_key]))) {
            filesLeft++;
            continue;
          }
          await sql`DELETE FROM chef_documents WHERE id = ${d.id}`;
          await audit("retention.purge_executed", "chef_documents", d.id, { chefId: d.chef_id, type: d.type });
          totalPurged++;
        }
      }
    }
  }

  // ===== strategies 2 and 3: chefs and clients (orphan, soft-deleted, no legal hold) =====
  for (const { table, held, papers, others } of PEOPLE) {
    const period = getPeriod(policies, table);
    if (!period) {
      log(`retention: no policy for ${table} → skipping`);
      continue;
    }
    const mayGo = `${PAST_TERM} AND ${held.map((rows) => `NOT EXISTS (${rows})`).join(" AND ")}`;
    const expired = (await sql(`SELECT id FROM ${table} p WHERE ${mayGo}`, [period])) as Array<{ id: string }>;
    totalCandidates += expired.length;
    log(`retention: ${table} — ${expired.length} purgeable (period ${period})`);
    if (DRY_RUN) continue;

    for (const { id } of expired) {
      const folder = `${table}/${id}/`;
      // Asked again for each one: what is thrown away here never comes back.
      const [found] = (await sql(
        `SELECT array(${papers}) AS theirs, array(SELECT key FROM (${others}) AS f(key) WHERE starts_with(key, $3)) AS not_theirs
         FROM ${table} p WHERE p.id = $2 AND ${mayGo}`,
        [period, id, folder],
      )) as Array<{ theirs: string[]; not_theirs: string[] }>;
      if (!found) continue;
      let files = found.theirs;
      try {
        // Also what has no row: a receipt that was never sent in, an upload that stopped halfway.
        files = files.concat((await listR2Objects(folder)).map((file) => file.key));
      } catch (e) {
        log("retention: storage did not say which files there are:", e instanceof Error ? e.message : e);
        filesLeft++;
        continue;
      }
      files = [...new Set(files)].filter((key) => !found.not_theirs.includes(key));
      if (!(await throwAway(files))) {
        filesLeft++;
        continue;
      }
      // Notes and facts of the office about them go along too.
      const gone = await sql(`DELETE FROM ${table} p WHERE p.id = $2 AND ${mayGo} RETURNING id`, [period, id]);
      if (gone.length === 0) continue;
      await audit("retention.purge_executed", table, id, { files: files.length });
      totalPurged++;
    }
  }

  // ===== strategy 4: integration_outbox (messages that are finished) =====
  // A finished row still holds the text of the message, with names and shift details.
  // Waiting rows stay. Default 90 days; override via a retention_policy.
  {
    const period = getPeriod(policies, "integration_outbox") ?? "90 days";
    const finished = (await sql`
      SELECT id FROM integration_outbox
      WHERE status NOT IN ('pending', 'processing')
        AND (coalesce(sent_at, created_at) + ${period}::interval) < now()
    `) as Array<{ id: string }>;
    totalCandidates += finished.length;
    log(`retention: integration_outbox — ${finished.length} finished row(s) past ${period}`);

    if (!DRY_RUN && finished.length > 0) {
      const deleted = (await sql`
        DELETE FROM integration_outbox
        WHERE status NOT IN ('pending', 'processing')
          AND (coalesce(sent_at, created_at) + ${period}::interval) < now()
        RETURNING id
      `) as Array<{ id: string }>;
      await audit("retention.outbox_pruned", "integration_outbox", null, {
        deleted: deleted.length,
        period,
      });
      totalPurged += deleted.length;
    }
  }

  // ===== strategy 5: ai_embeddings (superseded chunks + chunks of erased sources) =====
  // What is left of a search that is gone. Nothing adds rows or reads them any more, but the rows hold
  // texts about people until the table is dropped. They are copies, so no legal hold attaches.
  //   (a) superseded chunks (replaced on reindex) older than 30 days.
  //   (b) chunks whose chef/client SOURCE row was soft-deleted >30 days ago — an erasure
  //       takes them at once (src/lib/domain/privacy-erasure.ts); this is the backstop for
  //       non-AVG soft-deletes. Fixed 30d window per the contract (independent of the
  //       retention_policies hard-delete periods, which govern the source rows themselves).
  {
    const exists = (await sql`SELECT to_regclass('public.ai_embeddings') IS NOT NULL AS ok`) as Array<{ ok: boolean }>;
    if (!exists[0]?.ok) {
      log("retention: ai_embeddings table absent → skipping");
    } else {
      const supersededCt = (await sql`
        SELECT count(*)::int AS n FROM ai_embeddings
        WHERE superseded_at IS NOT NULL AND superseded_at < now() - interval '30 days'
      `) as Array<{ n: number }>;
      const erasedCt = (await sql`
        SELECT count(*)::int AS n FROM ai_embeddings
        WHERE tenant_scope IN (
          SELECT 'chefId:' || id FROM chefs WHERE deleted_at IS NOT NULL AND deleted_at < now() - interval '30 days'
          UNION ALL
          SELECT 'clientId:' || id FROM clients WHERE deleted_at IS NOT NULL AND deleted_at < now() - interval '30 days'
        )
      `) as Array<{ n: number }>;
      const nSup = Number(supersededCt[0]?.n ?? 0);
      const nEr = Number(erasedCt[0]?.n ?? 0);
      totalCandidates += nSup + nEr;
      log(`retention: ai_embeddings — ${nSup} superseded >30d + ${nEr} erased-source chunk(s)`);

      if (!DRY_RUN && nSup + nEr > 0) {
        const delSup = (await sql`
          DELETE FROM ai_embeddings
          WHERE superseded_at IS NOT NULL AND superseded_at < now() - interval '30 days'
          RETURNING id
        `) as Array<{ id: string }>;
        const delEr = (await sql`
          DELETE FROM ai_embeddings
          WHERE tenant_scope IN (
            SELECT 'chefId:' || id FROM chefs WHERE deleted_at IS NOT NULL AND deleted_at < now() - interval '30 days'
            UNION ALL
            SELECT 'clientId:' || id FROM clients WHERE deleted_at IS NOT NULL AND deleted_at < now() - interval '30 days'
          )
          RETURNING id
        `) as Array<{ id: string }>;
        await audit("retention.ai_embeddings_pruned", "ai_embeddings", null, {
          superseded: delSup.length,
          erasedSource: delEr.length,
        });
        totalPurged += delSup.length + delEr.length;
      }
    }
  }

  // ===== strategy 6: ai_threads (chats with the assistant, always as a whole) =====
  // Counted from the last use. Of what somebody approved the row stays, without its content.
  // 90 days for the office and 30 for the portals; override via a retention_policy.
  for (const { policy, surfaces, standard } of [
    { policy: "ai_threads", surfaces: ["owner", "planner"], standard: "90 days" },
    { policy: "ai_threads_portal", surfaces: ["chef", "client"], standard: "30 days" },
  ]) {
    const period = getPeriod(policies, policy) ?? standard;
    const old = (await sql`
      SELECT id FROM ai_threads
      WHERE surface = ANY(${surfaces}) AND (last_used_at + ${period}::interval) < now()
    `) as Array<{ id: string }>;
    totalCandidates += old.length;
    log(`retention: ${policy} — ${old.length} chat(s) not used for ${period}`);

    if (!DRY_RUN && old.length > 0) {
      const deleted = (await sql`
        WITH old AS (
          SELECT id FROM ai_threads
          WHERE surface = ANY(${surfaces}) AND (last_used_at + ${period}::interval) < now()
        ), emptied AS (
          UPDATE ai_actions SET input = NULL, preview = NULL, result = NULL, fingerprint = NULL, undo = NULL
          WHERE thread_id IN (SELECT id FROM old)
        )
        DELETE FROM ai_threads WHERE id IN (SELECT id FROM old)
        RETURNING id
      `) as Array<{ id: string }>;
      await audit("retention.ai_threads_pruned", "ai_threads", null, { deleted: deleted.length, period, surfaces });
      totalPurged += deleted.length;
    }
  }

  // ===== strategy 7: notifications (the bell, read or not) =====
  // Default 1 year; override via a retention_policy.
  {
    const period = getPeriod(policies, "notifications") ?? "1 year";
    const old = (await sql`
      SELECT count(*)::int AS n FROM notifications WHERE (created_at + ${period}::interval) < now()
    `) as Array<{ n: number }>;
    const n = Number(old[0]?.n ?? 0);
    totalCandidates += n;
    log(`retention: notifications — ${n} older than ${period}`);

    if (!DRY_RUN && n > 0) {
      const deleted = (await sql`
        DELETE FROM notifications WHERE (created_at + ${period}::interval) < now() RETURNING id
      `) as Array<{ id: string }>;
      await audit("retention.notifications_pruned", "notifications", null, { deleted: deleted.length, period });
      totalPurged += deleted.length;
    }
  }

  // ===== strategy 8: ai_actions.undo (the old values that could still be put back) =====
  // Until the time that stands with it; without one nobody can use it. The row itself stays, as proof.
  {
    const late = (await sql`
      SELECT count(*)::int AS n FROM ai_actions WHERE undo IS NOT NULL AND (undo_until > now()) IS NOT TRUE
    `) as Array<{ n: number }>;
    const n = Number(late[0]?.n ?? 0);
    totalCandidates += n;
    log(`retention: ai_actions — ${n} undo(s) past their time`);

    if (!DRY_RUN && n > 0) {
      const emptied = (await sql`
        UPDATE ai_actions SET undo = NULL WHERE undo IS NOT NULL AND (undo_until > now()) IS NOT TRUE RETURNING id
      `) as Array<{ id: string }>;
      await audit("retention.ai_undo_emptied", "ai_actions", null, { emptied: emptied.length });
      totalPurged += emptied.length;
    }
  }

  // ===== strategy 9: ai_facts (what the office remembered and no longer counts) =====
  // Refused, replaced, withdrawn, never answered, or past its last day. What counts stays.
  // Default 1 year; override via a retention_policy.
  {
    const period = getPeriod(policies, "ai_facts") ?? "1 year";
    const old = (await sql`
      SELECT count(*)::int AS n FROM ai_facts
      WHERE (status <> 'active' AND (updated_at + ${period}::interval) < now()) OR (valid_until + ${period}::interval) < now()
    `) as Array<{ n: number }>;
    const n = Number(old[0]?.n ?? 0);
    totalCandidates += n;
    log(`retention: ai_facts — ${n} not counting for ${period}`);

    if (!DRY_RUN && n > 0) {
      const deleted = (await sql`
        DELETE FROM ai_facts
        WHERE (status <> 'active' AND (updated_at + ${period}::interval) < now()) OR (valid_until + ${period}::interval) < now()
        RETURNING id
      `) as Array<{ id: string }>;
      await audit("retention.ai_facts_pruned", "ai_facts", null, { deleted: deleted.length, period });
      totalPurged += deleted.length;
    }
  }

  // ===== strategy 10: office_reminders (ticked off) =====
  // An open one stays, however old. Default 1 year; override via a retention_policy.
  {
    const period = getPeriod(policies, "office_reminders") ?? "1 year";
    const old = (await sql`
      SELECT count(*)::int AS n FROM office_reminders WHERE (done_at + ${period}::interval) < now()
    `) as Array<{ n: number }>;
    const n = Number(old[0]?.n ?? 0);
    totalCandidates += n;
    log(`retention: office_reminders — ${n} ticked off more than ${period} ago`);

    if (!DRY_RUN && n > 0) {
      const deleted = (await sql`
        DELETE FROM office_reminders WHERE (done_at + ${period}::interval) < now() RETURNING id
      `) as Array<{ id: string }>;
      await audit("retention.office_reminders_pruned", "office_reminders", null, { deleted: deleted.length, period });
      totalPurged += deleted.length;
    }
  }

  // ===== strategy 11: rate_limits (counters of tries, by hashed key) =====
  // No counter looks back longer than two hours. Default 7 days; override via a retention_policy.
  {
    const period = getPeriod(policies, "rate_limits") ?? "7 days";
    const old = (await sql`
      SELECT count(*)::int AS n FROM rate_limits WHERE (updated_at + ${period}::interval) < now()
    `) as Array<{ n: number }>;
    const n = Number(old[0]?.n ?? 0);
    totalCandidates += n;
    log(`retention: rate_limits — ${n} not used for ${period}`);

    if (!DRY_RUN && n > 0) {
      const deleted = (await sql`
        DELETE FROM rate_limits WHERE (updated_at + ${period}::interval) < now() RETURNING scope
      `) as Array<{ scope: string }>;
      await audit("retention.rate_limits_pruned", "rate_limits", null, { deleted: deleted.length, period });
      totalPurged += deleted.length;
    }
  }

  // ===== strategy 12: report PDFs of the assistant =====
  // No row knows about them, and nobody can open them once the link stopped working.
  if (!workerR2Configured()) {
    log("retention: reports — no storage to look in → skipping");
  } else {
    const old = (await listR2Objects(REPORTS.folder)).filter((file) => file.at.getTime() < Date.now() - REPORTS.days * 24 * 3600_000);
    totalCandidates += old.length;
    log(`retention: reports — ${old.length} older than ${REPORTS.days} days`);

    if (!DRY_RUN && old.length > 0) {
      if (await throwAway(old.map((file) => file.key))) {
        await audit("retention.reports_pruned", "reports", null, { deleted: old.length, period: `${REPORTS.days} days` });
        totalPurged += old.length;
      } else filesLeft++;
    }
  }

  log(
    `retention: done — ${totalCandidates} candidate(s); ${DRY_RUN ? "0 purged (dry-run)" : `${totalPurged} purged`}`,
  );
  if (filesLeft > 0) {
    throw new Error(`${filesLeft} keer kon een bestand niet uit de opslag. Wat erbij hoort staat er nog. De volgende keer probeert deze taak het weer.`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[retention] FAILED:", err);
    process.exit(1);
  });
