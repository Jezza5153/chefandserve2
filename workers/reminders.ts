/**
 * reminders worker — PR-REM-1.
 *
 * Daily cron (06:30 Amsterdam, after document-expiry). Evaluates every enabled
 * reminder_rules row, finds matching chefs for "today + lead_days", and fires an
 * email and/or in-app notification to the configured recipients. Idempotent via
 * the reminder_sends ledger (unique on rule_id+chef_id+occurrence_key): the row
 * insert is the gate — we only send when the insert returns a fresh id.
 *
 * Dark-launched: no-op unless REMINDERS_ENABLED=true (like the retention worker),
 * so it ships inert until a human flips the flag.
 *
 * Triggers: chef_birthday (annual; Feb-29 → Feb-28 in common years), id_document_expiry,
 * certificate_expiry, chef_inactivity (no recent chef_events activity). custom_date is reserved.
 *
 * Run manually: `npx tsx workers/reminders.ts` (or via supervisor --run-now=reminders).
 */

import { audit, log, mustBeAbleToMail, sendPlainEmail, sql } from "./_lib";

const ENABLED = process.env.REMINDERS_ENABLED === "true";
const TZ = "Europe/Amsterdam";

type Rule = {
  id: string;
  name: string;
  trigger_type: string;
  lead_days: number | string;
  channel: string;
  recipients: string[];
  recipient_roles: string[];
  notify_subject_chef: boolean;
  params: Record<string, unknown> | string | null;
};

type Candidate = {
  chefId: string | null;
  chefUserId: string | null;
  chefEmail: string | null;
  chefName: string | null;
  targetDate: string; // YYYY-MM-DD the reminder is FOR
  occurrenceKey: string;
};

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** Add n days to a YYYY-MM-DD date string (pure date math, UTC-safe). */
function addDays(isoDate: string, n: number): { iso: string; y: number; m: number; d: number } {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + n);
  return {
    iso: dt.toISOString().slice(0, 10),
    y: dt.getUTCFullYear(),
    m: dt.getUTCMonth() + 1,
    d: dt.getUTCDate(),
  };
}

function asParams(p: Rule["params"]): Record<string, unknown> {
  if (!p) return {};
  if (typeof p === "string") {
    try {
      return JSON.parse(p) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return p;
}

type ChefRow = { chef_id: string; user_id: string | null; email: string | null; full_name: string | null };

function toCandidate(r: ChefRow, targetDate: string, occurrenceKey: string): Candidate {
  return {
    chefId: r.chef_id,
    chefUserId: r.user_id,
    chefEmail: r.email,
    chefName: r.full_name,
    targetDate,
    occurrenceKey,
  };
}

async function findCandidates(rule: Rule, today: string): Promise<Candidate[]> {
  const lead = Number(rule.lead_days) || 0;
  const t = addDays(today, lead);
  const params = asParams(rule.params);

  switch (rule.trigger_type) {
    case "chef_birthday": {
      const rows = (await sql`
        SELECT c.id AS chef_id, c.user_id, c.email, c.full_name
        FROM chefs c
        WHERE c.deleted_at IS NULL AND c.status <> 'archived' AND c.date_of_birth IS NOT NULL
          AND extract(month from c.date_of_birth) = ${t.m}
          AND extract(day from c.date_of_birth) = ${t.d}
      `) as ChefRow[];
      // Feb-29 birthdays in a common year → celebrate on Feb-28.
      let extra: ChefRow[] = [];
      if (t.m === 2 && t.d === 28 && !isLeap(t.y)) {
        extra = (await sql`
          SELECT c.id AS chef_id, c.user_id, c.email, c.full_name
          FROM chefs c
          WHERE c.deleted_at IS NULL AND c.status <> 'archived' AND c.date_of_birth IS NOT NULL
            AND extract(month from c.date_of_birth) = 2 AND extract(day from c.date_of_birth) = 29
        `) as ChefRow[];
      }
      return [...rows, ...extra].map((r) => toCandidate(r, t.iso, String(t.y)));
    }

    case "id_document_expiry": {
      const rows = (await sql`
        SELECT c.id AS chef_id, c.user_id, c.email, c.full_name
        FROM chefs c
        WHERE c.deleted_at IS NULL AND c.id_expires_at IS NOT NULL
          AND c.id_expires_at::date = ${t.iso}::date
      `) as ChefRow[];
      return rows.map((r) => toCandidate(r, t.iso, t.iso));
    }

    case "certificate_expiry": {
      const rows = (await sql`
        SELECT d.id AS doc_id, d.chef_id, c.user_id, c.email, c.full_name
        FROM chef_documents d
        JOIN chefs c ON c.id = d.chef_id
        WHERE d.deleted_at IS NULL AND d.status = 'verified' AND d.type = 'certificate'
          AND d.expires_at IS NOT NULL AND (d.expires_at AT TIME ZONE ${TZ})::date = ${t.iso}::date
      `) as Array<ChefRow & { doc_id: string }>;
      return rows.map((r) => toCandidate(r, t.iso, `${r.doc_id}:${t.iso}`));
    }

    case "chef_inactivity": {
      // "Inactive" = active chef (joined > thresholdDays ago, so not brand-new) who has
      // generated NO activity event in the last thresholdDays. chef_events captures the
      // chef's OWN actions — accept/reject proposals, submit hours, update availability,
      // cancel — so "no events" is a direct disengagement signal. This replaces the older
      // placements-booking proxy, which measured what WE did (booked them), not what the
      // chef did; a quiet-but-still-on-an-old-recurring-placement chef is now caught.
      const threshold = Number(params.thresholdDays) || 60;
      const rows = (await sql`
        SELECT c.id AS chef_id, c.user_id, c.email, c.full_name
        FROM chefs c
        WHERE c.deleted_at IS NULL AND c.status = 'active'
          AND c.joined_at < now() - (${threshold} || ' days')::interval
          AND NOT EXISTS (
            SELECT 1 FROM chef_events e
            WHERE e.chef_id = c.id
              AND e.occurred_at > now() - (${threshold} || ' days')::interval
          )
      `) as ChefRow[];
      // One inactivity ping per chef per month at most.
      return rows.map((r) => toCandidate(r, today, `${today.slice(0, 7)}`));
    }

    default:
      log(`reminders: trigger '${rule.trigger_type}' not implemented — skipping rule ${rule.name}`);
      return [];
  }
}

async function expandRoleEmails(roleKeys: string[]): Promise<string[]> {
  if (!roleKeys.length) return [];
  const rows = (await sql`
    SELECT DISTINCT u.email FROM users u
    JOIN user_roles ur ON ur.user_id = u.id
    JOIN roles r ON r.id = ur.role_id
    WHERE r.key = ANY(${roleKeys}::text[]) AND u.status = 'active' AND u.email IS NOT NULL
  `) as Array<{ email: string }>;
  return rows.map((r) => r.email);
}

async function expandRoleUserIds(roleKeys: string[]): Promise<string[]> {
  if (!roleKeys.length) return [];
  const rows = (await sql`
    SELECT DISTINCT u.id FROM users u
    JOIN user_roles ur ON ur.user_id = u.id
    JOIN roles r ON r.id = ur.role_id
    WHERE r.key = ANY(${roleKeys}::text[]) AND u.status = 'active'
  `) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

const LONG_DAY = new Intl.DateTimeFormat("nl-NL", { dateStyle: "long", timeZone: "UTC" });
const inWords = (dayKey: string) => LONG_DAY.format(new Date(dayKey));

function emailContent(rule: Rule, c: Candidate): { subject: string; body: string } {
  const name = c.chefName ?? "een chef";
  const when = inWords(c.targetDate);
  switch (rule.trigger_type) {
    case "chef_birthday":
      return { subject: `🎂 ${name} is binnenkort jarig`, body: `${name} is jarig op ${when}.` };
    case "id_document_expiry":
      return { subject: `🪪 ID van ${name} verloopt`, body: `Het ID-bewijs van ${name} verloopt op ${when}.` };
    case "certificate_expiry":
      return { subject: `📄 Certificaat van ${name} verloopt`, body: `Een certificaat van ${name} verloopt op ${when}.` };
    case "chef_inactivity":
      return { subject: `💤 ${name} is al een tijd inactief`, body: `${name} heeft al een tijd geen activiteit getoond (geen reacties, uren of beschikbaarheid).` };
    default:
      return { subject: `Herinnering: ${rule.name}`, body: `Herinnering voor ${name} (${when}).` };
  }
}

const APP = process.env.NEXT_PUBLIC_APP_URL ?? "https://chefandserve2.vercel.app";

/** What the chef reads about the own paper, and where the chef goes. The other text is for the office. */
function forTheChef(rule: Rule, c: Candidate): { subject: string; body: string; path: string } {
  const paper = { id_document_expiry: "Je ID-bewijs", certificate_expiry: "Je certificaat" }[rule.trigger_type];
  if (!paper) return { ...emailContent(rule, c), path: "/chef" };
  return {
    subject: `${paper} verloopt binnenkort`,
    body: `Zet een nieuw exemplaar bij Mijn documenten. ${paper} verloopt op ${inWords(c.targetDate)}.`,
    path: "/chef/documenten",
  };
}

/** `document-expiry.ts` told the chef about this paper before this rule was there. Once is enough. */
async function chefHeard(rule: Rule, c: Candidate): Promise<boolean> {
  if (!c.chefUserId || !["id_document_expiry", "certificate_expiry"].includes(rule.trigger_type)) return false;
  const isId = rule.trigger_type === "id_document_expiry";
  const earlier = await sql`
    SELECT 1 FROM notifications n
    JOIN chef_documents d ON d.id::text = n.entity_id
    WHERE n.user_id = ${c.chefUserId} AND n.entity_type = 'chef_document' AND n.type = 'document_expiring_soon'
      AND (d.expires_at AT TIME ZONE ${TZ})::date = ${c.targetDate}::date
      AND ((${isId}::boolean AND d.type IN ('id_document', 'id_copy_front', 'id_copy_back'))
        OR d.id::text = ${c.occurrenceKey.split(":")[0]!})
    LIMIT 1
  `;
  return earlier.length > 0;
}

async function main() {
  if (!ENABLED) {
    log("reminders: disabled (set REMINDERS_ENABLED=true to activate)");
    return;
  }
  log("reminders: starting");

  const [{ today }] = (await sql`SELECT (now() AT TIME ZONE ${TZ})::date::text AS today`) as Array<{ today: string }>;
  const rules = (await sql`SELECT * FROM reminder_rules WHERE enabled = true`) as Rule[];
  log(`reminders: ${rules.length} enabled rule(s); today=${today}`);

  const failed = new Map<string, string>();
  for (const rule of rules) {
    try {
      const candidates = await findCandidates(rule, today);
      for (const c of candidates) {
        // Resolve recipients (emails) + in-app user ids.
        const tellChef = rule.notify_subject_chef && !(await chefHeard(rule, c));
        const chefEmail = tellChef ? c.chefEmail?.trim().toLowerCase() : undefined;
        const emailSet = new Set<string>();
        for (const e of rule.recipients) emailSet.add(e);
        for (const e of await expandRoleEmails(rule.recipient_roles)) emailSet.add(e);
        if (chefEmail) emailSet.add(chefEmail);
        const emails = [...emailSet].map((e) => e.trim().toLowerCase()).filter((e) => EMAIL_RE.test(e));

        const userIdSet = new Set<string>();
        if (tellChef && c.chefUserId) userIdSet.add(c.chefUserId);
        for (const id of await expandRoleUserIds(rule.recipient_roles)) userIdSet.add(id);
        const userIds = [...userIdSet];

        const wantsEmail = rule.channel === "email" || rule.channel === "both";
        const wantsInApp = rule.channel === "in_app" || rule.channel === "both";
        const totalRecipients = (wantsEmail ? emails.length : 0) + (wantsInApp ? userIds.length : 0);

        // What is in the ledger is never sent again, so nothing goes in while no mail can leave.
        if (wantsEmail) mustBeAbleToMail(emails);

        // Idempotency gate: only send if the ledger insert is fresh.
        const inserted = (await sql`
          INSERT INTO reminder_sends (rule_id, chef_id, occurrence_key, target_date, channel, recipient_count, status)
          VALUES (${rule.id}, ${c.chefId}, ${c.occurrenceKey}, ${c.targetDate}::date, ${rule.channel}, 0, 'pending')
          ON CONFLICT DO NOTHING
          RETURNING id
        `) as Array<{ id: string }>;
        if (inserted.length === 0) continue; // already fired this occurrence
        const sendId = inserted[0].id;

        if (totalRecipients === 0) {
          await sql`UPDATE reminder_sends SET status = 'skipped_empty' WHERE id = ${sendId}`;
          await audit("reminder.skipped_empty", "reminder_rules", rule.id, {
            chefId: c.chefId,
            occurrenceKey: c.occurrenceKey,
          });
          continue;
        }

        const { subject, body } = emailContent(rule, c);
        const own = forTheChef(rule, c);

        // sendPlainEmail never throws — it returns { ok, error }. Count failures so
        // we don't record a green 'sent' when nothing was actually delivered.
        let emailFailures = 0;
        // `document-expiry.ts` reads this: what only the office heard, that job still tells the chef.
        let chefTold = false;
        if (wantsEmail) {
          const html = `<div><p>${body}</p><p style="color:#888;font-size:12px">Herinnering: ${rule.name} · ${Number(rule.lead_days) || 0} dag(en) vooraf</p></div>`;
          const ownHtml = `<div><p>${own.body}</p><p><a href="${APP}${own.path}">Open de app</a></p></div>`;
          for (const to of emails) {
            const res = to === chefEmail ? await sendPlainEmail(to, own.subject, ownHtml) : await sendPlainEmail(to, subject, html);
            if (res.ok) {
              chefTold ||= to === chefEmail;
            } else {
              emailFailures++;
              log(`reminders: email to ${to} failed for rule '${rule.name}': ${res.error ?? "unknown"}`);
            }
          }
        }
        let inAppDelivered = 0;
        if (wantsInApp) {
          const office = { subject, body, path: c.chefId ? `/admin/business/chefs/${c.chefId}` : "/admin/business" };
          for (const uid of userIds) {
            const read = uid === c.chefUserId ? own : office;
            await sql`
              INSERT INTO notifications (user_id, type, title, body, action_url, entity_type, entity_id)
              VALUES (${uid}, 'reminder', ${read.subject}, ${read.body}, ${read.path}, 'reminder_rules', ${rule.id})
            `;
            inAppDelivered++;
            chefTold ||= uid === c.chefUserId;
          }
        }

        // If every email failed AND no in-app notification went out, nothing was
        // delivered — record 'error' (+ detail) rather than 'sent'. NOTE: the
        // idempotency slot is already consumed, so a hard email outage is NOT
        // auto-retried next run; status='error' + detail surface it for a human.
        const emailDelivered = wantsEmail ? emails.length - emailFailures : 0;
        const delivered = emailDelivered + inAppDelivered;
        const status = delivered > 0 ? "sent" : "error";
        if (emailFailures > 0 && emailDelivered === 0) failed.set(rule.name, "geen enkele mail kon weg");
        await sql`UPDATE reminder_sends
          SET status = ${status}, recipient_count = ${delivered},
              detail = ${JSON.stringify({ emailDelivered, emailFailures, inAppDelivered, chefTold })}::jsonb
          WHERE id = ${sendId}`;
        await audit(delivered > 0 ? "reminder.fired" : "reminder.delivery_failed", "reminder_rules", rule.id, {
          chefId: c.chefId,
          occurrenceKey: c.occurrenceKey,
          channel: rule.channel,
          emailDelivered,
          emailFailures,
          inAppDelivered,
        });
      }
      await sql`UPDATE reminder_rules SET last_run_at = now() WHERE id = ${rule.id}`;
    } catch (e) {
      log(`reminders: rule '${rule.name}' failed:`, e);
      failed.set(rule.name, e instanceof Error ? e.message : String(e));
      await audit("reminder.error", "reminder_rules", rule.id, { error: String(e) }).catch(() => {});
    }
  }

  log("reminders: done");
  // The other rules had their turn. Now the health page has to hear that one did not work.
  if (failed.size > 0) throw new Error([...failed].map(([name, why]) => `${name}: ${why}`).join("; "));
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[reminders] FAILED:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
