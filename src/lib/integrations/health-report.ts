/**
 * What works, per part, for /admin/system, /admin/system/health and the alarm
 * (`health-alerts.ts`).
 *
 * A part is only "ok" on evidence: an answer just now, or a success on record that is not too
 * old. "The key is filled in" is not evidence.
 */
import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { and, desc, eq, isNotNull, like, notInArray, sql } from "drizzle-orm";

import { aiEnabled, assistantSetupProblem } from "@/lib/ai/config";
import { supplierBlock, type SupplierBlock } from "@/lib/ai/supplier-block";
import { db } from "@/lib/db/client";
import { backupRuns, businessSettings, emailMessages, integrationOutbox, webhooksReceived } from "@/lib/db/schema";
import { formatDutchDay } from "@/lib/dutch-time";
import { env, TEST_ENVIRONMENTS } from "@/lib/env";
import { pushSetup, type ChannelSetup } from "@/lib/integrations/push";
import { whatsAppSetup } from "@/lib/integrations/whatsapp";
import { mailIsLive } from "@/lib/mailer";
import { getR2 } from "@/lib/r2";

export type PartState = "ok" | "late" | "broken" | "never" | "off";

export type HealthPart = {
  key: string;
  label: string;
  state: PartState;
  lastOkAt: Date | null;
  /** what is going on, in one line */
  detail: string;
  /** what to do about it, in one line */
  todo?: string;
  /** worth a mail to the super admin */
  alarm: boolean;
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The backup runs at night, so a good one is never older than a day and a bit. */
const BACKUP_MAX_AGE = 26 * HOUR;

/* ----- background jobs ---------------------------------------------------- */

/** Written by workers/_run.ts under `job:<name>`. */
type JobState = {
  label: string;
  schedule: string;
  since: string;
  status?: "ok" | "skipped" | "failed";
  reason?: string | null;
  lastRunAt?: string;
  lastOkAt?: string;
};

/** Time between two runs, for the kinds of schedule in workers/supervisor.ts. */
export function interval(schedule: string): number {
  const [minute = "", hour = "", , , weekday] = schedule.split(" ");
  const step = (field: string) => (field.startsWith("*/") ? Number(field.slice(2)) : null);
  if (weekday !== "*") return 7 * 24 * HOUR;
  if (hour === "*") return (step(minute) ?? 60 / minute.split(",").length) * MINUTE;
  return (step(hour) ?? 24) * HOUR;
}

function jobPart(name: string, job: JobState, now: number): HealthPart {
  const every = interval(job.schedule);
  const allowed = every + Math.min(Math.max(every, 10 * MINUTE), 2 * HOUR);
  const since = Date.parse(job.since);
  const lastRunAt = job.lastRunAt ? Date.parse(job.lastRunAt) : null;
  const lastOkAt = job.lastOkAt ? new Date(job.lastOkAt) : null;
  const part = { key: `job:${name}`, label: job.label, lastOkAt };

  if (!job.status || lastRunAt === null) {
    return {
      ...part,
      state: "never",
      detail: "Heeft nog nooit gedraaid.",
      todo: `Wacht op de eerste keer, of start hem op Railway: npx tsx supervisor.ts --run-now=${name}`,
      alarm: now - since > allowed,
    };
  }
  if (job.status === "skipped") {
    return { ...part, state: "off", detail: `Doet niets: ${job.reason}.`, todo: "Niets, als dit zo bedoeld is.", alarm: false };
  }
  if (job.status === "failed") {
    return {
      ...part,
      state: "broken",
      detail: `De laatste keer mislukt: ${job.reason}`,
      todo: `Los de oorzaak op en start hem op Railway: npx tsx supervisor.ts --run-now=${name}`,
      // A job that runs every few minutes may stumble once.
      alarm: now - (lastOkAt?.getTime() ?? since) > 30 * MINUTE,
    };
  }
  const late = now - lastRunAt > allowed;
  return {
    ...part,
    state: late ? "late" : "ok",
    detail: late ? "Had al weer moeten draaien." : "Draait op tijd.",
    todo: late ? "Kijk op Railway of de achtergronddienst loopt en start hem opnieuw." : undefined,
    alarm: late,
  };
}

/** The service on Railway that starts every job. Something runs every two minutes. */
function workerPart(jobs: JobState[], now: number): HealthPart {
  const last = Math.max(0, ...jobs.map((j) => (j.lastRunAt ? Date.parse(j.lastRunAt) : 0)));
  const part = { key: "worker", label: "Achtergronddienst (Railway)", lastOkAt: last ? new Date(last) : null };
  const todo = "Open de service op Railway, bekijk de logs en start hem opnieuw.";
  if (!last) return { ...part, state: "never", detail: "Heeft zich nog nooit gemeld.", todo, alarm: true };
  if (now - last > HOUR) {
    return { ...part, state: "broken", detail: "Staat stil: uren, herinneringen en controles lopen niet.", todo, alarm: true };
  }
  if (now - last > 15 * MINUTE) return { ...part, state: "late", detail: "Is langer stil dan normaal.", todo, alarm: false };
  return { ...part, state: "ok", detail: "Loopt.", alarm: false };
}

/* ----- parts that are asked now -------------------------------------------- */

/** One missed answer is not an outage: ask again before calling something broken. */
async function askTwice<T>(ask: () => Promise<T>): Promise<T> {
  const inTime = () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("geen antwoord")), 5_000);
    });
    return Promise.race([ask(), late]).finally(() => clearTimeout(timer));
  };
  return inTime().catch(async () => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    return inTime();
  });
}

async function databasePart(): Promise<HealthPart> {
  const part = { key: "database", label: "Database" };
  try {
    const ms = await askTwice(async () => {
      const start = Date.now();
      await db.execute(sql`SELECT 1`);
      return Date.now() - start;
    });
    return { ...part, state: "ok", lastOkAt: new Date(), detail: `Antwoordt in ${ms} ms.`, alarm: false };
  } catch {
    return {
      ...part,
      state: "broken",
      lastOkAt: null,
      detail: "Antwoordt niet. Zonder database werkt niets.",
      todo: "Kijk op neonstatus.com en controleer DATABASE_URL op Vercel.",
      alarm: true,
    };
  }
}

/** The site is live on Vercel, and still no mail reaches anybody: src/lib/mailer.ts decides on APP_ENV. */
function mailHeldBack(): Pick<HealthPart, "state" | "detail" | "todo" | "alarm"> | null {
  const { APP_ENV, MAIL_REDIRECT_TO, NODE_ENV, VERCEL_ENV } = process.env;
  if (VERCEL_ENV !== "production" || NODE_ENV !== "production" || mailIsLive()) return null;
  const name = APP_ENV?.trim().toLowerCase();
  const meant = TEST_ENVIRONMENTS.some((known) => known === name);
  return {
    state: meant ? "off" : "broken",
    detail: `${MAIL_REDIRECT_TO?.trim() ? "Alle mail gaat naar de testmailbox" : "Alle mail wordt tegengehouden"}, want APP_ENV staat op "${name}".`,
    todo: "Is dit de echte site? Zet APP_ENV dan op production op Vercel, of haal hem weg.",
    alarm: !meant,
  };
}

async function mailOutPart(): Promise<HealthPart> {
  const [last] = await db
    .select({ at: emailMessages.createdAt })
    .from(emailMessages)
    .where(notInArray(emailMessages.status, ["failed", "bounced", "suppressed"]))
    .orderBy(desc(emailMessages.createdAt))
    .limit(1);
  const part = { key: "mail-out", label: "Mail versturen", lastOkAt: last?.at ?? null };
  const refused = await askTwice(async () => {
    const res = await fetch("https://api.resend.com/domains", {
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}` },
    });
    if (res.ok) return null;
    // Both mean that Resend knows the key: it may only send, or we asked too much this second.
    const { name } = (await res.json().catch(() => ({}))) as { name?: string };
    if (res.status === 401 && name === "restricted_api_key") return null;
    if (res.status === 429 && name === "rate_limit_exceeded") return null;
    throw new Error(`HTTP ${res.status}`);
  }).catch((err: Error) => err.message);
  if (refused) {
    return {
      ...part,
      state: "broken",
      detail: `Resend weigert onze sleutel of is weg (${refused}).`,
      todo: "Controleer RESEND_API_KEY op Vercel en kijk op resend-status.com.",
      alarm: true,
    };
  }
  const held = mailHeldBack();
  if (held) return { ...part, ...held };
  if (!last) return { ...part, state: "never", detail: "Er is nog geen mail verstuurd.", todo: "Stuur een inloglink naar jezelf.", alarm: false };
  return { ...part, state: "ok", detail: "Resend antwoordt en kent onze sleutel.", alarm: false };
}

async function filesPart(): Promise<HealthPart> {
  const part = { key: "files", label: "Bestanden (R2)" };
  const r2 = getR2();
  if (!r2) {
    return {
      ...part,
      state: "off",
      lastOkAt: null,
      detail: "Doet niets: de R2-sleutels ontbreken. Documenten uploaden kan niet.",
      todo: "Vul R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET en R2_ENDPOINT in op Vercel.",
      alarm: false,
    };
  }
  try {
    // Our key may only do things with files, so ask for one file and not for the bucket.
    await askTwice(() => r2.client.send(new ListObjectsV2Command({ Bucket: r2.bucket, MaxKeys: 1 })));
    return { ...part, state: "ok", lastOkAt: new Date(), detail: "De opslag antwoordt.", alarm: false };
  } catch {
    return {
      ...part,
      state: "broken",
      lastOkAt: null,
      detail: "De opslag antwoordt niet of weigert onze sleutel. Documenten openen en uploaden lukt niet.",
      todo: "Controleer de R2-sleutels op Vercel en kijk op cloudflarestatus.com.",
      alarm: true,
    };
  }
}

/* ----- parts with a success on record --------------------------------------- */

async function mailInPart(): Promise<HealthPart> {
  const received = (valid: boolean) =>
    db
      .select({ at: webhooksReceived.createdAt })
      .from(webhooksReceived)
      .where(and(eq(webhooksReceived.source, "resend_inbound"), eq(webhooksReceived.signatureValid, valid)))
      .orderBy(desc(webhooksReceived.createdAt))
      .limit(1)
      .then(([row]) => row?.at ?? null);
  const [lastOkAt, lastRefused] = await Promise.all([received(true), received(false)]);
  const part = { key: "mail-in", label: "Mail ontvangen", lastOkAt, alarm: false };
  if (!process.env.RESEND_INBOUND_SECRET) {
    return {
      ...part,
      state: "off",
      detail: "Doet niets: RESEND_INBOUND_SECRET ontbreekt.",
      todo: "Maak de webhook aan bij Resend en zet de sleutel op Vercel.",
    };
  }
  if (lastRefused && (!lastOkAt || lastRefused > lastOkAt)) {
    return {
      ...part,
      state: "broken",
      detail: "De laatste mail is geweigerd: de handtekening klopt niet.",
      todo: "Vergelijk RESEND_INBOUND_SECRET op Vercel met de webhook bij Resend.",
      alarm: true,
    };
  }
  if (!lastOkAt) return { ...part, state: "never", detail: "Er is nog geen mail binnengekomen.", todo: "Stuur een proefmail." };
  return { ...part, state: "ok", detail: "De laatste mail kwam goed binnen." };
}

async function channelPart(key: string, label: string, provider: string, setup: ChannelSetup): Promise<HealthPart> {
  const [row] = await db
    .select({
      sentAt: sql<string | null>`max(${integrationOutbox.sentAt})`,
      failedAt: sql<string | null>`max(${integrationOutbox.createdAt}) FILTER (WHERE ${integrationOutbox.status} = 'failed')`,
      waiting: sql<number>`count(*) FILTER (WHERE ${integrationOutbox.status} IN ('pending', 'processing')
        AND ${integrationOutbox.nextAttemptAt} < now() - interval '30 minutes')::int`,
    })
    .from(integrationOutbox)
    .where(eq(integrationOutbox.provider, provider));
  const lastOkAt = row?.sentAt ? new Date(row.sentAt) : null;
  const part = { key, label, lastOkAt };

  if (setup.state === "off") {
    return { ...part, state: "off", detail: `Doet niets: ${setup.reason}.`, todo: "Niets, als dit zo bedoeld is.", alarm: false };
  }
  if (setup.state === "broken") {
    return { ...part, state: "broken", detail: `Staat aan, maar ${setup.reason}.`, todo: "Vul de sleutel in op Vercel.", alarm: true };
  }
  if (row?.failedAt && (!lastOkAt || new Date(row.failedAt) > lastOkAt)) {
    return {
      ...part,
      state: "broken",
      detail: "Het laatste bericht is na zes pogingen niet aangekomen.",
      todo: "Bekijk de reden bij Integraties, Outbox.",
      alarm: true,
    };
  }
  if (row?.waiting) {
    return {
      ...part,
      state: "late",
      detail: `${row.waiting} berichten wachten langer dan een half uur.`,
      todo: "Kijk of de taak 'Push en WhatsApp versturen' loopt.",
      alarm: true,
    };
  }
  if (!lastOkAt) return { ...part, state: "never", detail: "Er is nog geen bericht aangekomen.", todo: "Stuur een proefbericht.", alarm: false };
  return { ...part, state: "ok", detail: "Het laatste bericht is aangenomen.", alarm: false };
}

/** What is wrong, and what to do first. */
const SUPPLIER_BLOCKS: Record<SupplierBlock["reason"], [string, string]> = {
  no_credit: ["Het tegoed voor het taalmodel is op.", "Vul het tegoed aan"],
  bad_key: ["De sleutel van het taalmodel werkt niet meer.", "Zet er een nieuwe sleutel in"],
  over_budget: ["Het maandbudget van de assistent is op.", "Verhoog de limiet bij de leverancier van het taalmodel"],
};

async function assistantPart(settings: Map<string, { value: unknown; updatedAt: Date }>, now: number): Promise<HealthPart> {
  // Both rows are kept by the assistant itself: a tally per answer, and the failures in a row.
  const lastOkAt = settings.get("ai_usage")?.updatedAt ?? null;
  const { fails = 0, lastFailAt = null } = (settings.get("ai_breaker")?.value ?? {}) as { fails?: number; lastFailAt?: number | null };
  const part = { key: "assistant", label: "Assistent", lastOkAt };
  if (!aiEnabled()) {
    return { ...part, state: "off", detail: "Doet niets: AI_ENABLED staat niet aan.", todo: "Niets, als dit zo bedoeld is.", alarm: false };
  }
  const problem = assistantSetupProblem();
  if (problem) {
    return { ...part, state: "broken", detail: `Staat aan, maar kan niet starten: ${problem}`, todo: "Pas de instelling aan op Vercel.", alarm: true };
  }
  // Nobody gets an answer until somebody has done this, or until the month of a limit is over.
  const block = await supplierBlock(new Date(now));
  if (block) {
    const [detail, first] = SUPPLIER_BLOCKS[block.reason];
    const wait = block.until ? ` Anders werkt hij weer vanaf ${formatDutchDay(block.until, { day: "numeric", month: "long" })}.` : "";
    return { ...part, state: "broken", detail, todo: `${first} en klik op de pagina van de assistent op "Probeer opnieuw".${wait}`, alarm: true };
  }
  if (fails > 0) {
    return {
      ...part,
      state: "broken",
      detail: "De laatste vraag kreeg geen antwoord van het model.",
      todo: "Een storing gaat vaak vanzelf over. Blijft het zo, kijk dan in de logs op Vercel.",
      alarm: lastFailAt !== null && now - lastFailAt > 30 * MINUTE,
    };
  }
  if (!lastOkAt) return { ...part, state: "never", detail: "Er is nog geen vraag beantwoord.", todo: "Stel een proefvraag.", alarm: false };
  return { ...part, state: "ok", detail: "De laatste vraag is beantwoord.", alarm: false };
}

async function backupPart(job: JobState | undefined, now: number): Promise<HealthPart> {
  const [[good], [last]] = await Promise.all([
    db.select({ at: backupRuns.finishedAt }).from(backupRuns).where(eq(backupRuns.status, "ok")).orderBy(desc(backupRuns.startedAt)).limit(1),
    // One without an end is still busy.
    db.select({ status: backupRuns.status }).from(backupRuns).where(isNotNull(backupRuns.finishedAt)).orderBy(desc(backupRuns.startedAt)).limit(1),
  ]);
  const lastOkAt = good?.at ?? null;
  const part = { key: "backup", label: "Reservekopie", lastOkAt };
  const todo = "Volg het stukje 'Backup' in workers/README.md.";
  if (!job || job.status === "skipped") {
    const why = job?.reason ?? "de achtergronddienst kent deze taak nog niet";
    return { ...part, state: "off", detail: `Er wordt geen reservekopie gemaakt: ${why}.`, todo, alarm: false };
  }
  if (job.status === "failed" || last?.status === "failed") {
    return { ...part, state: "broken", detail: `De laatste reservekopie is mislukt: ${job.reason ?? "zie de logs"}`, todo, alarm: true };
  }
  if (!lastOkAt) {
    return { ...part, state: "never", detail: "Er is nog nooit een reservekopie gemaakt.", todo, alarm: now - Date.parse(job.since) > BACKUP_MAX_AGE };
  }
  if (now - lastOkAt.getTime() > BACKUP_MAX_AGE) {
    return { ...part, state: "late", detail: "De laatste reservekopie is ouder dan een dag.", todo, alarm: true };
  }
  return { ...part, state: "ok", detail: "Gemaakt, teruggelezen en gecontroleerd.", alarm: false };
}

/* ----- all together ---------------------------------------------------------- */

export async function getSystemHealth(now = Date.now()): Promise<HealthPart[]> {
  const database = await databasePart();
  // The rest is read from the database: without it there is nothing true to say.
  if (database.state === "broken") return [database];

  const rows = await db
    .select({ key: businessSettings.key, value: businessSettings.value, updatedAt: businessSettings.updatedAt })
    .from(businessSettings)
    .where(sql`${like(businessSettings.key, "job:%")} OR ${businessSettings.key} IN ('ai_usage', 'ai_breaker')`)
    .orderBy(businessSettings.key);
  const settings = new Map(rows.map((r) => [r.key, r]));
  const jobs = rows
    .filter((r) => r.key.startsWith("job:"))
    .map((r) => ({ name: r.key.slice(4), state: r.value as JobState }));

  const [mailOut, mailIn, files, push, whatsapp, assistant, backup] = await Promise.all([
    mailOutPart(),
    mailInPart(),
    filesPart(),
    channelPart("push", "Pushberichten", "web_push", pushSetup()),
    channelPart("whatsapp", "WhatsApp", "whatsapp", whatsAppSetup()),
    assistantPart(settings, now),
    backupPart(jobs.find((j) => j.name === "backup")?.state, now),
  ]);
  return [
    database,
    mailOut,
    mailIn,
    files,
    push,
    whatsapp,
    assistant,
    backup,
    workerPart(jobs.map((j) => j.state), now),
    ...jobs.filter((j) => j.name !== "backup").map((j) => jobPart(j.name, j.state, now)),
  ];
}
