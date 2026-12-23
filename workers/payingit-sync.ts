/**
 * Payingit sync — Friday 17:00.
 *
 * STATUS: DRY-RUN ONLY. The real Payingit push (CSV/SFTP/REST) is deferred
 * until Maarten has their integration call — this worker never sends anything
 * to Payingit. It exists to give an accurate weekly picture of what IS waiting
 * to be paid out, so:
 *   1. Selects approved hours that are in no live payroll batch. Not those of a chef who
 *      sends their own invoice: they are paid through /admin/business/betalingen
 *   2. Logs how many there are
 *   3. Sends the office an email summary: who, and how much together
 *   4. Audit-logs the dry-run
 *
 * SOURCE OF TRUTH: the `shift_hours` table, with the same conditions as
 * getPayrollPreview() behind /admin/business/payroll. That page asks what to do with a chef
 * who works both ways; this mail counts those hours. The amount is worked out as on that page:
 * hours × rate per shift, plus the surcharges stored when the hours were approved. Change both.
 *
 * When the real Payingit integration ships, add the actual push where the
 * "ACTUAL PUSH" comment is below.
 */
import { sql, sendPlainEmail, officeRecipients, audit, log } from "./_lib";

const euro = (cents: number) =>
  new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" }).format(cents / 100);

async function main() {
  log("payingit-sync start (DRY-RUN)");

  // Pull admin-approved, not-yet-exported hours — the real payout backlog.
  const pending = await sql`
    SELECT h.id, h.chef_id, h.shift_id, h.worked_minutes, h.chef_rate_cents,
           (SELECT coalesce(sum(sc.chef_amount_cents), 0)::int FROM shift_hour_surcharges sc
            WHERE sc.shift_hours_id = h.id) AS chef_surcharge_cents,
           s.role_needed, s.starts_at, s.ends_at,
           c.full_name AS chef_name, cl.company_name
    FROM shift_hours h
    INNER JOIN shifts s ON s.id = h.shift_id
    INNER JOIN chefs c ON c.id = h.chef_id
    INNER JOIN clients cl ON cl.id = h.client_id
    WHERE h.status = 'admin_approved'
      AND h.payingit_exported_at IS NULL
      AND c.employment_type IS DISTINCT FROM 'zzp'
      AND NOT EXISTS (
        SELECT 1 FROM payroll_batch_lines l
        WHERE l.shift_hours_id = h.id AND l.status <> 'void'
      )
    ORDER BY s.starts_at DESC
  ` as Array<{
    id: string;
    chef_id: string;
    shift_id: string;
    worked_minutes: number;
    chef_rate_cents: number;
    chef_surcharge_cents: number;
    role_needed: string;
    starts_at: Date;
    ends_at: Date;
    chef_name: string;
    company_name: string;
  }>;

  log(`Found ${pending.length} admin-approved hours awaiting payout`);
  if (pending.length === 0) {
    log("Nothing to sync — exiting");
    process.exit(0);
  }

  const surchargeCents = pending.reduce((sum, h) => sum + h.chef_surcharge_cents, 0);
  const totalCents = pending.reduce(
    (sum, h) => sum + Math.round((h.worked_minutes / 60) * h.chef_rate_cents),
    surchargeCents,
  );

  // ACTUAL PUSH TO PAYINGIT WOULD HAPPEN HERE (deferred — no real push yet).
  // For now we just email a summary.
  const recipients = await officeRecipients("weekly_digest");
  let mailed = true;
  if (recipients.length > 0) {
    const html = `
      <div style="font-family: -apple-system, sans-serif; max-width: 560px; margin: 0 auto; padding: 20px;">
        <h1 style="font-family: Georgia, serif; color: #29292A;">Payingit sync (dry-run)</h1>
        <p style="color: #29292A;">
          De Payingit-bridge is nog niet live (geen automatische push).
          ${pending.length} goedgekeurde uren-regels wachten op uitbetaling.
          Samen ${euro(totalCents)} voor de chefs${surchargeCents ? `, waarvan ${euro(surchargeCents)} toeslag` : ""}.
          Zet ze klaar via een batch op /admin/business/payroll.
        </p>
        <h2 style="font-family: Georgia, serif; color: #29292A; margin-top: 24px;">
          Goedgekeurde uren wachtend (${pending.length})
        </h2>
        <ul style="line-height: 1.8; color: #29292A; font-size: 13px;">
          ${pending
            .map(
              (r) =>
                `<li><strong>${r.chef_name}</strong> @ ${r.company_name} — ${new Date(r.starts_at).toLocaleDateString("nl-NL", { timeZone: "Europe/Amsterdam" })} · ${r.role_needed}</li>`,
            )
            .join("")}
        </ul>
      </div>
    `;
    const sendResult = await sendPlainEmail(
      recipients,
      `[Dry-run] Payingit-sync: ${pending.length} uren wachten op uitbetaling`,
      html,
    );
    log(sendResult.ok ? "email send: ok" : `email send FAILED: ${sendResult.error}`);
    mailed = sendResult.ok;
  }

  await audit("worker.payingit_sync_dryrun", "system", null, {
    hoursCount: pending.length,
    mode: "DRY_RUN",
  });

  process.exit(mailed ? 0 : 1);
}

main().catch((e) => {
  log("worker crashed:", e);
  process.exit(1);
});
