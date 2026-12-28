/**
 * document-expiry worker — PR-CHEF-12. Daily cron.
 *
 * A document is still valid on the day in expires_at. Days are Dutch calendar days.
 *
 *   1. An approved document whose last day was before today becomes 'expired'.
 *   2. The chef hears about it, and about a document that runs out within 30 days (once per 30 days).
 *      Only with DOCUMENT_CHEF_MESSAGES_ENABLED=true. The message names the kind of document and the
 *      date, never the name of the file. One message for all copies of the same ID, and none about an
 *      ID that a newer one replaced, or a paper about which a rule in `reminders.ts` tells the chef.
 *
 * Run manually: `tsx workers/document-expiry.ts`
 */

import { log, sql } from "./_lib";

/** The copies of an ID are one thing to the chef. Same kinds as ID_COPIES in src/lib/domain/chef-papers.ts. */
const ID_COPIES = ["id_document", "id_copy_front", "id_copy_back"];

function nameOf(type: string): string {
  if (ID_COPIES.includes(type)) return "Je ID-bewijs";
  if (type === "certificate") return "Je certificaat";
  if (type === "bsn_registration") return "Je uittreksel van de gemeente";
  if (type === "bank_card") return "De kopie van je bankpas";
  return "Een document van jou";
}

const LONG_DAY = new Intl.DateTimeFormat("nl-NL", { dateStyle: "long", timeZone: "UTC" });
/** `lastDay` is a day key. */
const advice = (lastDay: string) =>
  `Geldig tot en met ${LONG_DAY.format(new Date(lastDay))}. Zet een nieuw exemplaar bij Mijn documenten.`;

/**
 * Whether a rule that is on tells this chef about this paper: it still will, or it did. Then this job is
 * silent. A rule goes off once for a paper; when only the office heard that, this job tells the chef.
 */
async function toldByRule(d: { id: string; chef_id: string; type: string; last_day: string }): Promise<boolean> {
  if (process.env.REMINDERS_ENABLED !== "true") return false;
  const rules = await sql`
    SELECT 1 FROM reminder_rules r
    INNER JOIN chefs c ON c.id = ${d.chef_id}
    LEFT JOIN reminder_sends s ON s.rule_id = r.id AND s.chef_id = c.id
      AND s.occurrence_key IN (${d.last_day}, ${`${d.id}:${d.last_day}`})
    WHERE r.enabled AND r.notify_subject_chef
      AND ((r.channel IN ('in_app', 'both') AND c.user_id IS NOT NULL) OR (r.channel IN ('email', 'both') AND c.email IS NOT NULL))
      AND CASE r.trigger_type::text
        WHEN 'id_document_expiry' THEN ${ID_COPIES.includes(d.type)}::boolean AND c.id_expires_at::date = ${d.last_day}::date
        WHEN 'certificate_expiry' THEN ${d.type === "certificate"}::boolean
        ELSE false
      END
      AND (
        (s.id IS NULL AND ${d.last_day}::date - r.lead_days >= (now() AT TIME ZONE 'Europe/Amsterdam')::date)
        OR s.detail->>'chefTold' = 'true'
      )
    LIMIT 1
  `;
  return rules.length > 0;
}

async function main() {
  log("document-expiry: starting");
  const tellChefs = process.env.DOCUMENT_CHEF_MESSAGES_ENABLED === "true";

  // ----- Step 1: mark expired -----
  const justExpired = (await sql`
    UPDATE chef_documents
    SET status = 'expired'
    WHERE status = 'verified'
      AND (expires_at AT TIME ZONE 'Europe/Amsterdam')::date < (now() AT TIME ZONE 'Europe/Amsterdam')::date
      AND deleted_at IS NULL
    RETURNING id, chef_id, type, (expires_at AT TIME ZONE 'Europe/Amsterdam')::date::text AS last_day
  `) as Array<{ id: string; chef_id: string; type: string; last_day: string }>;

  log(`marked ${justExpired.length} documents as expired`);

  const told = new Set<string>();
  for (const d of justExpired) {
    const [chef] = (await sql`
      SELECT user_id, id_expires_at >= (now() AT TIME ZONE 'Europe/Amsterdam')::date AS has_valid_id
      FROM chefs WHERE id = ${d.chef_id}
    `) as Array<{ user_id: string | null; has_valid_id: boolean | null }>;
    const isId = ID_COPIES.includes(d.type);
    const once = `${d.chef_id}:${isId ? "id" : d.id}`;
    if (tellChefs && chef?.user_id && !(isId && chef.has_valid_id) && !told.has(once) && !(await toldByRule(d))) {
      told.add(once);
      await sql`
        INSERT INTO notifications (user_id, type, title, body, action_url, entity_type, entity_id)
        VALUES (
          ${chef.user_id},
          'document_expired',
          ${`${nameOf(d.type)} is verlopen`},
          ${advice(d.last_day)},
          '/chef/documenten',
          'chef_document',
          ${d.id}
        )
      `;
    }
    await sql`
      INSERT INTO audit_log (action, resource, resource_id, after)
      VALUES (
        'chef_documents.expired_auto',
        'chef_documents',
        ${d.id},
        ${{ chefId: d.chef_id, type: d.type }}::jsonb
      )
    `;
  }

  if (!tellChefs) {
    log("done (messages to chefs are off)");
    return;
  }

  // ----- Step 2: 30-day expiry warnings -----
  // Find docs expiring within 30d AND no expiry-warning notif in last 30d
  // (we use entityType='chef_document' + type='document_expiring_soon' as
  // the cooldown marker)
  const warnings = (await sql`
    WITH due AS (
      SELECT d.id, d.chef_id, d.type, c.user_id, c.id_expires_at,
        d.type IN ('id_document', 'id_copy_front', 'id_copy_back') AS is_id,
        (d.expires_at AT TIME ZONE 'Europe/Amsterdam')::date AS last_day,
        (now() AT TIME ZONE 'Europe/Amsterdam')::date AS today
      FROM chef_documents d
      INNER JOIN chefs c ON c.id = d.chef_id
      WHERE d.status = 'verified' AND d.deleted_at IS NULL AND c.user_id IS NOT NULL
    )
    SELECT due.id, due.chef_id, due.type, due.user_id, due.is_id,
      due.last_day::text AS last_day, due.last_day - due.today AS days_left
    FROM due
    WHERE due.last_day - due.today BETWEEN 0 AND 30
      AND NOT (due.is_id AND coalesce(due.id_expires_at > due.last_day, false))
      AND NOT EXISTS (
        SELECT 1 FROM notifications n
        INNER JOIN chef_documents earlier ON earlier.id::text = n.entity_id
        WHERE n.user_id = due.user_id
          AND n.entity_type = 'chef_document'
          AND n.type = 'document_expiring_soon'
          AND n.created_at > now() - interval '30 days'
          AND (earlier.id = due.id
               OR (due.is_id AND earlier.type IN ('id_document', 'id_copy_front', 'id_copy_back')))
      )
    ORDER BY due.last_day, due.id
  `) as Array<{
    id: string;
    chef_id: string;
    type: string;
    user_id: string;
    is_id: boolean;
    last_day: string;
    days_left: number;
  }>;

  log(`${warnings.length} documents run out soon`);

  told.clear();
  for (const d of warnings) {
    const once = `${d.chef_id}:${d.is_id ? "id" : d.id}`;
    if (told.has(once) || (await toldByRule(d))) continue;
    told.add(once);
    const daysLeft = d.days_left;
    const when = daysLeft === 0 ? "vandaag" : `binnen ${daysLeft} ${daysLeft === 1 ? "dag" : "dagen"}`;
    await sql`
      INSERT INTO notifications (user_id, type, title, body, action_url, entity_type, entity_id)
      VALUES (
        ${d.user_id},
        'document_expiring_soon',
        ${`${nameOf(d.type)} verloopt ${when}`},
        ${advice(d.last_day)},
        '/chef/documenten',
        'chef_document',
        ${d.id}
      )
    `;
    await sql`
      INSERT INTO audit_log (action, resource, resource_id, after)
      VALUES (
        'chef_documents.expiry_warned',
        'chef_documents',
        ${d.id},
        ${{ chefId: d.chef_id, daysLeft }}::jsonb
      )
    `;
  }

  log(`done`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[document-expiry] FAILED:", err);
    process.exit(1);
  });
