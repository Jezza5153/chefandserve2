/**
 * Weekly digest — Monday 8am.
 *
 * Emails the office a summary of:
 *   - New chef/client submissions in the last 7 days
 *   - Shifts confirmed
 *   - Open shifts needing chefs
 *   - Hours waiting approval
 */
import { sql, sendPlainEmail, officeRecipients, audit, log, fmtDate } from "./_lib";

async function main() {
  log("weekly-digest start");
  const recipients = await officeRecipients("weekly_digest");
  if (recipients.length === 0) {
    log("nobody gets the weekly mail — skipping");
    process.exit(0);
  }

  // Seven whole Dutch days, up to and including yesterday: on Monday morning that is last week.
  const [day] = await sql`SELECT (now() AT TIME ZONE 'Europe/Amsterdam')::date::text AS today`;
  const today: string = day!.today;
  const newChefs = await sql`
    SELECT count(*)::int AS n FROM chef_submissions
    WHERE (created_at AT TIME ZONE 'Europe/Amsterdam')::date BETWEEN ${today}::date - 7 AND ${today}::date - 1
  `;
  const newClients = await sql`
    SELECT count(*)::int AS n FROM client_submissions
    WHERE (created_at AT TIME ZONE 'Europe/Amsterdam')::date BETWEEN ${today}::date - 7 AND ${today}::date - 1
  `;
  const openShifts = await sql`
    SELECT count(*)::int AS n FROM shifts WHERE status = 'open' AND starts_at > now()
  `;
  const upcomingConfirmed = await sql`
    SELECT count(*)::int AS n FROM placements
    WHERE status = 'confirmed'
      AND (created_at AT TIME ZONE 'Europe/Amsterdam')::date BETWEEN ${today}::date - 7 AND ${today}::date - 1
  `;
  const next7Shifts = await sql`
    SELECT s.role_needed, s.starts_at, c.company_name
    FROM shifts s
    INNER JOIN clients c ON c.id = s.client_id
    WHERE s.starts_at >= now()
      AND (s.starts_at AT TIME ZONE 'Europe/Amsterdam')::date < ${today}::date + 7
      AND s.status != 'cancelled'
    ORDER BY s.starts_at
    LIMIT 10
  `;

  // Money + KPIs from the nightly metrics snapshot (client_metrics_daily) +
  // the "te factureren" backlog.
  const last7 = await sql`
    SELECT COALESCE(SUM(spend_cents),0)::bigint AS rev,
           COALESCE(SUM(margin_cents),0)::bigint AS margin,
           COALESCE(SUM(filled_slots),0)::int AS filled,
           COALESCE(SUM(slots_count),0)::int AS slots
    FROM client_metrics_daily WHERE snapshot_date BETWEEN ${today}::date - 7 AND ${today}::date - 1
  `;
  const before7 = await sql`
    SELECT COALESCE(SUM(spend_cents),0)::bigint AS rev
    FROM client_metrics_daily
    WHERE snapshot_date BETWEEN ${today}::date - 14 AND ${today}::date - 8
  `;
  // What is on no live invoice yet, as `collectBillable` in src/lib/domain/invoicing.ts decides it:
  // final hours (in payroll or not) with their surcharges, costs to pass on and corrections. Hours
  // that are final are billed or in this same sum, so every correction of them counts, unless a
  // credit invoice took the hours back for good. A surcharge that was taken back for good before its
  // hours came free still has its live line, and comes off. Rounded as `computeChefAmountCents` does: divide last.
  const unbilled = await sql`
    SELECT (
      (SELECT COALESCE(SUM(ROUND(sh.worked_minutes::numeric * sh.client_rate_cents / 60)::int + (
          SELECT COALESCE(SUM(s.client_amount_cents), 0) FROM shift_hour_surcharges s WHERE s.shift_hours_id = sh.id
        ) - (
          SELECT COALESCE(SUM(l.amount_cents), 0) FROM invoice_lines l
          WHERE l.shift_hours_id = sh.id AND l.kind = 'surcharge' AND l.released_at IS NULL
        )), 0)
       FROM shift_hours sh
       LEFT JOIN invoice_lines il
         ON il.shift_hours_id = sh.id AND il.kind = 'hours' AND il.released_at IS NULL
       WHERE sh.status IN ('admin_approved', 'exported') AND il.id IS NULL)
      + (SELECT COALESCE(SUM(c.sell_amount_cents), 0) FROM chef_expense_claims c
         WHERE c.status = 'approved' AND c.sell_amount_cents > 0
           AND c.client_id IS NOT NULL AND c.invoice_line_id IS NULL)
      + (SELECT COALESCE(SUM(k.delta_client_amount_cents), 0)
         FROM shift_hour_corrections k
         JOIN shift_hours sh ON sh.id = k.original_shift_hours_id
         WHERE k.status IN ('approved', 'exported') AND sh.status IN ('admin_approved', 'exported')
           AND NOT EXISTS (
             SELECT 1 FROM invoice_lines il
             WHERE il.correction_id = k.id AND il.released_at IS NULL AND il.credits_line_id IS NULL
           )
           AND NOT EXISTS (
             SELECT 1 FROM invoice_lines il
             JOIN invoice_lines back ON back.credits_line_id = il.id AND back.released_at IS NULL
             JOIN invoices credit ON credit.id = back.invoice_id
             WHERE il.shift_hours_id = sh.id AND il.kind = 'hours' AND il.released_at IS NULL
               AND (credit.status = 'credit' OR credit.issued_at IS NOT NULL)
           ))
    )::bigint AS cents
  `;
  const topClient = await sql`
    SELECT c.company_name AS name, COALESCE(SUM(cmd.spend_cents),0)::bigint AS rev
    FROM client_metrics_daily cmd INNER JOIN clients c ON c.id = cmd.client_id
    WHERE cmd.snapshot_date BETWEEN ${today}::date - 7 AND ${today}::date - 1
    GROUP BY c.company_name ORDER BY rev DESC LIMIT 1
  `;

  const eur = (cents: number) =>
    `€${(Number(cents) / 100).toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const revNow = Number(last7[0]?.rev ?? 0);
  const revPrev = Number(before7[0]?.rev ?? 0);
  const revDeltaPct = revPrev > 0 ? Math.round(((revNow - revPrev) / revPrev) * 100) : null;
  const slots = Number(last7[0]?.slots ?? 0);
  const filled = Number(last7[0]?.filled ?? 0);
  const fillPct = slots > 0 ? Math.round((filled / slots) * 100) : null;
  const deltaLabel =
    revDeltaPct == null
      ? ""
      : revDeltaPct >= 0
        ? ` (▲ ${revDeltaPct}% t.o.v. de 7 dagen ervoor)`
        : ` (▼ ${Math.abs(revDeltaPct)}% t.o.v. de 7 dagen ervoor)`;
  const unbilledCents = Number(unbilled[0]?.cents ?? 0);

  const html = `
    <div style="font-family: -apple-system, sans-serif; max-width: 560px; margin: 0 auto; padding: 20px;">
      <h1 style="font-family: Georgia, serif; color: #29292A;">Chef &amp; Serve — weekoverzicht</h1>
      <p style="color: #29292A;">Hier is je samenvatting van de afgelopen 7 dagen:</p>

      <ul style="line-height: 1.8; color: #29292A;">
        <li><strong>${newChefs[0]?.n ?? 0}</strong> nieuwe chef-aanmeldingen</li>
        <li><strong>${newClients[0]?.n ?? 0}</strong> nieuwe klant-aanvragen</li>
        <li><strong>${openShifts[0]?.n ?? 0}</strong> open shifts (wachten op chef)</li>
        <li><strong>${upcomingConfirmed[0]?.n ?? 0}</strong> nieuwe bevestigde plaatsingen</li>
      </ul>

      <h2 style="font-family: Georgia, serif; color: #29292A; margin-top: 32px;">Geld &amp; KPI's (afgelopen 7 dagen)</h2>
      <ul style="line-height: 1.8; color: #29292A;">
        <li>Omzet: <strong>${eur(revNow)}</strong>${deltaLabel}</li>
        <li>Tariefmarge: <strong>${eur(Number(last7[0]?.margin ?? 0))}</strong></li>
        <li>Bezettingsgraad: <strong>${fillPct == null ? "—" : `${fillPct}%`}</strong></li>
        <li>Te factureren: <strong>${eur(unbilledCents)}</strong> aan goedgekeurde uren en kosten</li>
        ${
          topClient[0] && Number(topClient[0].rev) > 0
            ? `<li>Grootste klant: <strong>${topClient[0].name}</strong> (${eur(Number(topClient[0].rev))})</li>`
            : ""
        }
      </ul>

      <h2 style="font-family: Georgia, serif; color: #29292A; margin-top: 32px;">Komende 7 dagen</h2>
      <ul style="line-height: 1.8; color: #29292A;">
        ${next7Shifts
          .map(
            (s) =>
              `<li>${fmtDate(s.starts_at)} — ${s.role_needed} @ ${s.company_name}</li>`,
          )
          .join("")}
        ${next7Shifts.length === 0 ? "<li>Geen shifts ingepland.</li>" : ""}
      </ul>

      <p style="margin-top: 32px; color: #29292A;">
        <a href="${process.env.NEXT_PUBLIC_APP_URL ?? "https://chefandserve2.vercel.app"}/admin/business"
           style="background: #801B2B; color: #fff; padding: 12px 20px; border-radius: 999px; text-decoration: none; font-size: 12px; letter-spacing: 0.18em; text-transform: uppercase;">
          Open dashboard
        </a>
        &nbsp;&nbsp;
        <a href="${process.env.NEXT_PUBLIC_APP_URL ?? "https://chefandserve2.vercel.app"}/admin/business/reporting"
           style="display: inline-block; border: 1px solid #801B2B; color: #801B2B; padding: 11px 20px; border-radius: 999px; text-decoration: none; font-size: 12px; letter-spacing: 0.18em; text-transform: uppercase;">
          Bekijk rapportage
        </a>
      </p>

      <p style="margin-top: 32px; font-size: 11px; color: #888;">
        Verstuurd door de weekly-digest worker · ${new Date().toLocaleString("nl-NL", { timeZone: "Europe/Amsterdam" })}
      </p>
    </div>
  `;

  const result = await sendPlainEmail(
    recipients,
    "Chef & Serve — weekoverzicht",
    html,
  );

  if (result.ok) {
    log(`digest sent to ${recipients.length} people`);
    await audit("worker.weekly_digest", "system", null, {
      recipients: recipients.length,
      newChefs: newChefs[0]?.n,
      newClients: newClients[0]?.n,
      revenueCents: revNow,
      unbilledCents,
    });
    process.exit(0);
  } else {
    log(`digest FAILED: ${result.error}`);
    process.exit(1);
  }
}

main().catch((e) => {
  log("worker crashed:", e);
  process.exit(1);
});
