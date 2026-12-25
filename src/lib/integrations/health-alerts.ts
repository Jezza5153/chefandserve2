/**
 * The alarm: a mail and a bell to the super admin when an important part is late or broken, at
 * most once a day per problem, and one line when it is over.
 *
 * Who notices a stopped worker? Not the worker. That is why Vercel starts /api/cron/health-check
 * too (vercel.json), next to the worker's own job.
 *
 * Off unless HEALTH_ALERTS_ENABLED=true.
 */
import { render } from "@react-email/components";
import { and, inArray, like, notInArray, sql } from "drizzle-orm";

import { OwnerMessageEmail } from "@/emails/OwnerMessageEmail";
import { db } from "@/lib/db/client";
import { businessSettings } from "@/lib/db/schema";
import { amsterdamDayKey } from "@/lib/dutch-time";
import { officeContact, sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { recordEmailMessage } from "@/lib/integrations/email";
import { getSystemHealth, type HealthPart } from "@/lib/integrations/health-report";
import { createNotificationsFanOut } from "@/lib/integrations/notifications";
import { deliver } from "@/lib/mailer";
import { officeUserIds, recipientsFor } from "@/lib/notifications";

const PAGE = "/admin/system/health";
/**
 * One row per problem in business_settings: { label, over?, unmailed? }. `updated_at` = last told.
 * `unmailed`: the bell rang, but the mail was refused.
 */
const PREFIX = "health_alert:";

export type AlertResult =
  | { skipped: string }
  /** `mailed`: null = there was nothing to tell, or nobody wants the mail */
  | { problems: string[]; told: string[]; over: string[]; mailed: boolean | null };

type Claimed = HealthPart & { onlyMail: boolean };

/**
 * Take the problems nobody was told about in the last day, and those whose mail was refused.
 * Two checks at once: one gets them.
 */
async function claim(problems: HealthPart[]): Promise<Claimed[]> {
  if (problems.length === 0) return [];
  const claimed = await db
    .insert(businessSettings)
    .values(problems.map((p) => ({ key: PREFIX + p.key, value: { label: p.label } })))
    .onConflictDoUpdate({
      target: businessSettings.key,
      set: {
        value: sql`excluded.value || jsonb_build_object('onlyMail', ${businessSettings.value} ? 'unmailed')`,
        updatedAt: sql`now()`,
      },
      setWhere: sql`${businessSettings.updatedAt} < now() - interval '24 hours' OR ${businessSettings.value} ? 'unmailed'`,
    })
    .returning({ key: businessSettings.key, value: businessSettings.value });
  return problems.flatMap((p) => {
    const row = claimed.find((c) => c.key === PREFIX + p.key);
    return row ? [{ ...p, onlyMail: (row.value as { onlyMail?: boolean }).onlyMail === true }] : [];
  });
}

/** Close the problems that are gone. The row stays: a problem that comes and goes is told once a day. */
async function closeSolved(stillThere: HealthPart[]): Promise<string[]> {
  const closed = await db
    .update(businessSettings)
    .set({ value: sql`${businessSettings.value} || '{"over": true}'` })
    .where(
      and(
        like(businessSettings.key, `${PREFIX}%`),
        sql`${businessSettings.value}->>'over' IS NULL`,
        stillThere.length > 0
          ? notInArray(businessSettings.key, stillThere.map((p) => PREFIX + p.key))
          : undefined,
      ),
    )
    .returning({ value: businessSettings.value });
  return closed.map((row) => (row.value as { label: string }).label);
}

/**
 * Without the database nobody can be looked up and nothing can be claimed or recorded: hence the
 * address from the settings, and deliver() instead of sendEmail(). Resend itself keeps this at one
 * mail a day: the same key with the same mail is not sent twice.
 */
async function mailDatabaseDown(problem: HealthPart, today: string): Promise<boolean> {
  const sent = await deliver({
    to: env.JEZZA_EMAIL,
    subject: "Chef & Serve: de database antwoordt niet",
    html: await render(OwnerMessageEmail({ title: "De database antwoordt niet", body: `${problem.detail}\n\nWat te doen: ${problem.todo}` })),
    office: officeContact(),
    idempotencyKey: `health-database-${today}`,
  });
  return sent.ok;
}

export async function sendHealthAlerts(): Promise<AlertResult> {
  if (process.env.HEALTH_ALERTS_ENABLED !== "true") return { skipped: "HEALTH_ALERTS_ENABLED staat niet aan" };

  const problems = (await getSystemHealth()).filter((p) => p.alarm);
  const database = problems.find((p) => p.key === "database");
  if (database) {
    const mailed = await mailDatabaseDown(database, amsterdamDayKey(new Date()));
    return { problems: ["database"], told: ["database"], over: [], mailed };
  }

  // A stopped worker makes every job late. That is one problem, not twenty.
  const workerStopped = problems.some((p) => p.key === "worker");
  const told = await claim(problems.filter((p) => !workerStopped || !p.key.startsWith("job:")));
  const over = await closeSolved(problems);
  const result = { problems: problems.map((p) => p.key), told: told.map((p) => p.key), over };
  if (told.length === 0 && over.length === 0) return { ...result, mailed: null };

  const title =
    told.length > 0 ? `Er is iets stuk: ${told.map((p) => p.label).join(", ")}` : `Opgelost: ${over.join(", ")}`;
  // The page shows the technical reason. That stays out of the mail: it can hold data.
  const lines = [
    ...told.map((p) => `${p.label}: ${p.state === "broken" ? "werkt niet" : p.state === "late" ? "is te laat" : "heeft nog nooit gewerkt"}. ${p.todo ?? ""}`),
    ...(over.length > 0 && told.length > 0 ? [`Opgelost: ${over.join(", ")}.`] : []),
  ];
  const body = [...lines, "Kijk voor de stand van zaken op de pagina Systeemstatus."].join("\n\n");

  if (over.length > 0 || told.some((p) => !p.onlyMail)) {
    await createNotificationsFanOut(await officeUserIds("error_critical"), { type: "system_health", title, body, actionUrl: PAGE });
  }

  const to = await recipientsFor("error_critical");
  if (to.length === 0) return { ...result, mailed: null }; // switched off on /admin/system/notifications
  const sent = await sendEmail({
    to,
    subject: `Chef & Serve: ${title.charAt(0).toLowerCase()}${title.slice(1)}`,
    react: OwnerMessageEmail({ title, body: `${body}\n\n${env.NEXT_PUBLIC_APP_URL}${PAGE}` }),
  });
  if (!sent.ok && told.length > 0) {
    await db
      .update(businessSettings)
      .set({ value: sql`${businessSettings.value} || '{"unmailed": true}'` })
      .where(inArray(businessSettings.key, told.map((p) => PREFIX + p.key)));
  }
  if (sent.ok) {
    await recordEmailMessage({
      providerMessageId: sent.id,
      toEmail: to[0]!,
      template: "OwnerMessageEmail",
      eventKey: "system_health",
    });
  }
  return { ...result, mailed: sent.ok };
}
