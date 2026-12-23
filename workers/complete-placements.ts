/**
 * complete-placements worker — PR-CHEF-1.
 *
 * Runs every 30 minutes on Railway. Two responsibilities:
 *
 *   1. Flip placements.status from 'confirmed' → 'completed' when the shift
 *      end time + 1 hour buffer has passed. (1-hour buffer accommodates
 *      shifts that run slightly late; admin can still manually correct via
 *      the placement page if a chef no-shows. A cancelled shift is left alone.)
 *
 *   2. INSERT a draft shift_hours row for every completed placement of the last
 *      60 days that has none, so also for one an earlier run did not get to:
 *      without that row nobody is paid or billed. One statement: all rows or none.
 *      Idempotent — `shift_hours.placementId` is UNIQUE, so re-running the
 *      worker never duplicates rows.
 *
 * The chef's "Uren in te dienen" card on /chef appears the next time they
 * load the dashboard, sourced from this row. CHEF-PR4 clock-out recovery: when
 * CLOCK_OUT_RECOVERY_ENABLED=true, the chef ALSO gets an immediate in-app prompt
 * to submit (instead of waiting for hours-reminders' first +24h nudge), unless the
 * shift ended more than 48 hours ago.
 *
 * Run manually: `tsx workers/complete-placements.ts`
 */

import { audit, log, logError, sql } from "./_lib";

async function main() {
  const startedAt = new Date();
  log("complete-placements: starting");

  // ----- Step 1: flip confirmed → completed -----
  // SHIFT endsAt > 1 hour ago. We use the SQL clock, not Node's, for
  // determinism across timezones / clock skew.
  const flipped = await sql`
    WITH targets AS (
      SELECT p.id AS placement_id, s.ends_at > s.starts_at AS has_length
      FROM placements p
      INNER JOIN shifts s ON s.id = p.shift_id
      WHERE p.status = 'confirmed'
        AND s.status <> 'cancelled'
        AND s.ends_at < now() - interval '1 hour'
      FOR UPDATE OF p SKIP LOCKED
    )
    UPDATE placements
    SET status = 'completed', completed_at = now(), updated_at = now()
    FROM targets
    WHERE placements.id = targets.placement_id
    RETURNING placements.id AS placement_id, placements.shift_id, targets.has_length
  ` as Array<{ placement_id: string; shift_id: string; has_length: boolean }>;

  log(`flipped ${flipped.length} placements to completed`);

  // ----- Step 2: create draft shift_hours rows -----
  // What was flipped just now always counts, however old. A shift that ends before it starts
  // cannot have hours; it is skipped, so that it does not stop the others.
  const flippedIds = flipped.map((p) => p.placement_id);
  const created = await sql`
    WITH made AS (
      INSERT INTO shift_hours (
        placement_id, shift_id, chef_id, client_id,
        started_at, ended_at, break_minutes, worked_minutes,
        chef_rate_cents, client_rate_cents,
        status
      )
      SELECT
        p.id, s.id, p.chef_id, s.client_id,
        s.starts_at, s.ends_at, 0, floor(extract(epoch FROM s.ends_at - s.starts_at) / 60)::int,
        coalesce(p.chef_rate_cents, s.chef_rate_cents, 0), coalesce(s.client_rate_cents, 0),
        'draft'
      FROM placements p
      INNER JOIN shifts s ON s.id = p.shift_id
      WHERE p.status = 'completed'
        AND s.status <> 'cancelled'
        AND s.ends_at > s.starts_at
        AND s.ends_at < now() - interval '1 hour'
        AND (s.ends_at > now() - interval '60 days' OR p.id = ANY(${flippedIds}))
        AND NOT EXISTS (SELECT 1 FROM shift_hours h WHERE h.placement_id = p.id)
      ON CONFLICT (placement_id) DO NOTHING
      RETURNING id, placement_id, shift_id, chef_id
    ), logged AS (
      INSERT INTO audit_log (action, resource, resource_id, after, created_at)
      SELECT 'shift_hours.draft_created', 'shift_hours', id,
             jsonb_build_object('placementId', placement_id, 'chefId', chef_id, 'via', 'worker'), now()
      FROM made
    )
    SELECT made.id AS hours_id, made.placement_id, made.shift_id,
           ch.user_id AS chef_user_id, c.company_name,
           s.ends_at > now() - interval '48 hours' AS is_recent
    FROM made
    INNER JOIN shifts s ON s.id = made.shift_id
    INNER JOIN chefs ch ON ch.id = made.chef_id
    LEFT JOIN clients c ON c.id = s.client_id
  ` as Array<{
    hours_id: string;
    placement_id: string;
    shift_id: string;
    chef_user_id: string | null;
    company_name: string | null;
    is_recent: boolean;
  }>;
  const missedBefore = created.filter((h) => !flippedIds.includes(h.placement_id)).length;

  for (const p of flipped.filter((f) => !f.has_length)) {
    await logError({
      message: "complete-placements: shift ends before it starts, no hours made",
      context: { job: "complete-placements", placementId: p.placement_id, shiftId: p.shift_id },
    });
  }

  // CHEF-PR4 clock-out recovery: the draft (the "provisional clock-out") now
  // exists, so prompt the chef to submit their hours RIGHT AWAY — instead of
  // only on next dashboard load, with hours-reminders' first nudge 24h later.
  // Fires once (only on a freshly-created draft). In-app; dark-launched.
  if (process.env.CLOCK_OUT_RECOVERY_ENABLED === "true") {
    for (const h of created) {
      if (!h.is_recent || !h.chef_user_id) continue;
      const where = h.company_name ?? "een klant";
      await sql`
        INSERT INTO notifications (user_id, type, title, body, action_url, entity_type, entity_id)
        VALUES (
          ${h.chef_user_id}, 'hours_ready_to_submit',
          'Je shift is afgerond — dien je uren in',
          ${`${where}: vul je gewerkte uren in zodat ze getekend en uitbetaald kunnen worden.`},
          ${`/chef/hours/${h.placement_id}`}, 'shift_hours', ${h.hours_id}
        )
      `.catch((e) => log(`clock-out-recovery: notify failed (${h.placement_id}): ${String(e)}`));
    }
  }

  // ----- Step 3: advance the parent SHIFT to 'completed' -----
  // The shift backbone follows its placements (mirrors
  // src/lib/domain/shift-status.ts rule 2 — kept inline because the worker
  // can't import src/lib). A shift is completed when it has ended AND it has at
  // least one live placement (accepted, confirmed, completed) AND every live placement
  // is 'completed'. Scoped to the shifts we just touched this run, and never
  // resurrects a 'cancelled' shift.
  const shiftIds = Array.from(new Set([...flipped, ...created].map((p) => p.shift_id)));
  let completedShifts = 0;
  if (shiftIds.length > 0) {
    const updatedShifts = await sql`
      UPDATE shifts s
      SET status = 'completed', updated_at = now()
      WHERE s.id = ANY(${shiftIds})
        AND s.status NOT IN ('completed', 'cancelled')
        AND s.ends_at <= now()
        AND EXISTS (
          SELECT 1 FROM placements p
          WHERE p.shift_id = s.id AND p.status IN ('accepted', 'confirmed', 'completed')
        )
        AND NOT EXISTS (
          SELECT 1 FROM placements p
          WHERE p.shift_id = s.id
            AND p.status IN ('accepted', 'confirmed')
        )
      RETURNING s.id
    ` as Array<{ id: string }>;
    completedShifts = updatedShifts.length;
    for (const s of updatedShifts) {
      await audit("shift.completed", "shifts", s.id, { via: "worker" });
    }
  }

  log(
    `created ${created.length} draft shift_hours rows (${missedBefore} missed by an earlier run), completed ${completedShifts} shifts (took ${
      Date.now() - startedAt.getTime()
    }ms)`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[complete-placements] FAILED:", err);
    process.exit(1);
  });
