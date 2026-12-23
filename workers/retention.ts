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
 * Legal hold = hours, a claim, an own invoice or a payment of the chef; hours, a claim or an
 * invoice of the client. The database also refuses the delete for those, and for `placements` and
 * `ratings`. Held rows are skipped, and that must happen here: files go before the row does.
 *
 * Run: `npx tsx workers/retention.ts`  (default → "disabled", exits 0)
 */

import { audit, log, sql } from "./_lib";
import { deleteR2Object, workerR2Configured } from "./_r2";

const ENABLED = process.env.RETENTION_ENABLED === "true";
const DRY_RUN = process.env.RETENTION_DRY_RUN !== "false"; // default true (safe)

type Policy = { entity_type: string; retention_period: string };

function getPeriod(policies: Policy[], entityType: string): string | null {
  return policies.find((p) => p.entity_type === entityType)?.retention_period ?? null;
}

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
    log("retention: WARNING — R2 not configured; document bytes will NOT be purged, DB rows only.");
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
      const docs = (await sql`
        SELECT id, chef_id, r2_key, filename
        FROM chef_documents
        WHERE deleted_at IS NOT NULL
          AND (deleted_at + ${period}::interval) < now()
      `) as Array<{ id: string; chef_id: string; r2_key: string; filename: string }>;
      totalCandidates += docs.length;
      log(`retention: chef_documents — ${docs.length} expired (period ${period})`);

      if (!DRY_RUN) {
        const r2 = workerR2Configured();
        for (const d of docs) {
          if (r2) {
            try {
              await deleteR2Object(d.r2_key);
            } catch (e) {
              log(`retention: R2 delete failed for ${d.r2_key} — skipping row`, e instanceof Error ? e.message : e);
              continue; // don't delete the row if we couldn't purge the bytes
            }
          }
          await sql`DELETE FROM chef_documents WHERE id = ${d.id}`;
          await audit("retention.purge_executed", "chef_documents", d.id, {
            chefId: d.chef_id,
            filename: d.filename,
            r2Purged: r2,
          });
          totalPurged++;
        }
      }
    }
  }

  // ===== strategy 2: chefs (orphan, soft-deleted, no legal hold) =====
  {
    const period = getPeriod(policies, "chefs");
    if (!period) {
      log("retention: no policy for chefs → skipping");
    } else {
      // Every table with a RESTRICT link to chefs. A new one goes on this list too.
      const chefsExpired = (await sql`
        SELECT id, full_name FROM chefs c
        WHERE deleted_at IS NOT NULL
          AND (deleted_at + ${period}::interval) < now()
          AND NOT EXISTS (SELECT 1 FROM shift_hours sh WHERE sh.chef_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM placements p WHERE p.chef_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM ratings rt WHERE rt.chef_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM chef_expense_claims ec WHERE ec.chef_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM chef_invoices ci WHERE ci.chef_id = c.id)
          AND NOT EXISTS (SELECT 1 FROM betaalbatch_regels br WHERE br.chef_id = c.id)
      `) as Array<{ id: string; full_name: string }>;
      totalCandidates += chefsExpired.length;
      log(`retention: chefs — ${chefsExpired.length} purgeable (period ${period})`);

      if (!DRY_RUN) {
        const r2 = workerR2Configured();
        for (const c of chefsExpired) {
          // purge any remaining document bytes first (rows cascade on chef delete)
          const docs = (await sql`SELECT r2_key FROM chef_documents WHERE chef_id = ${c.id}`) as Array<{ r2_key: string }>;
          if (r2) {
            for (const d of docs) {
              try {
                await deleteR2Object(d.r2_key);
              } catch (e) {
                log(`retention: R2 delete failed for ${d.r2_key}`, e instanceof Error ? e.message : e);
              }
            }
          }
          // Notes and facts of the office about the chef go along too.
          await sql`DELETE FROM chefs WHERE id = ${c.id}`;
          await audit("retention.purge_executed", "chefs", c.id, { documents: docs.length });
          totalPurged++;
        }
      }
    }
  }

  // ===== strategy 3: clients (orphan, soft-deleted, no legal hold) =====
  {
    const period = getPeriod(policies, "clients");
    if (!period) {
      log("retention: no policy for clients → skipping");
    } else {
      const clientsExpired = (await sql`
        SELECT id, company_name FROM clients cl
        WHERE deleted_at IS NOT NULL
          AND (deleted_at + ${period}::interval) < now()
          AND NOT EXISTS (SELECT 1 FROM shift_hours sh WHERE sh.client_id = cl.id)
          AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.client_id = cl.id)
          AND NOT EXISTS (SELECT 1 FROM chef_expense_claims ec WHERE ec.client_id = cl.id)
          AND NOT EXISTS (SELECT 1 FROM ratings rt WHERE rt.client_id = cl.id)
      `) as Array<{ id: string; company_name: string }>;
      totalCandidates += clientsExpired.length;
      log(`retention: clients — ${clientsExpired.length} purgeable (period ${period})`);

      if (!DRY_RUN) {
        for (const cl of clientsExpired) {
          await sql`DELETE FROM clients WHERE id = ${cl.id}`;
          await audit("retention.purge_executed", "clients", cl.id, { companyName: cl.company_name });
          totalPurged++;
        }
      }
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
  // Pure housekeeping/privacy — embeddings are DERIVED (never the system of record), so no
  // legal hold attaches. Contract: docs/ai/rag-ingestion-contract.md §Refresh + retention.
  //   (a) superseded chunks (replaced on reindex) older than 30 days.
  //   (b) chunks whose chef/client SOURCE row was soft-deleted >30 days ago — the AVG erasure
  //       flow purges synchronously (src/lib/ai/rag/purge.ts); this is the backstop for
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

  log(
    `retention: done — ${totalCandidates} candidate(s); ${DRY_RUN ? "0 purged (dry-run)" : `${totalPurged} purged`}`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[retention] FAILED:", err);
    process.exit(1);
  });
