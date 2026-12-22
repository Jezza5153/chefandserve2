/**
 * Runs one job and writes down what came of it, for /admin/system/health.
 *
 * State per job lives in business_settings under `job:<name>` (one row per job):
 *   { label, schedule, since, status, reason, lastRunAt, lastOkAt }
 * `src/lib/integrations/health-report.ts` reads it. A job that did nothing because it is
 * switched off or misses a key is 'skipped', never 'ok'.
 */
import { spawn } from "node:child_process";

import { logError, sql } from "./_lib";

export type Job = {
  name: string;
  /** cron, Europe/Amsterdam */
  schedule: string;
  /** what it does, as shown on the health page */
  label: string;
  /** environment switch: runs only on "true" */
  flag?: string;
  /** environment switch the other way round: "false" stops it */
  offSwitch?: string;
  /** switch of the owner at /admin/business/instellingen (business_settings key) */
  setting?: string;
  /** settings it cannot work without */
  needs?: string[];
} & ({ script: string } | { route: string });

export type Outcome = { status: "ok" } | { status: "skipped" | "failed"; reason: string };

const APP = process.env.NEXT_PUBLIC_APP_URL ?? "https://chefandserve2.vercel.app";
/** Longer than the longest `maxDuration` of the routes. */
const ROUTE_TIMEOUT_MS = 330_000;

/** What a route calls it when it is switched on but cannot work. */
const NOT_SET_UP: Record<string, string> = {
  "no OPENAI_API_KEY": "OPENAI_API_KEY ontbreekt op Vercel",
  "no model key": "OPENAI_API_KEY ontbreekt op Vercel",
  "owner not found": "er is geen actieve eigenaar",
};

/** Why the job may not start, or null. */
async function blocked(job: Job): Promise<Outcome | null> {
  if (job.flag && process.env[job.flag] !== "true") {
    return { status: "skipped", reason: `${job.flag} staat niet aan` };
  }
  if (job.offSwitch && process.env[job.offSwitch] === "false") {
    return { status: "skipped", reason: `${job.offSwitch} staat uit` };
  }
  if (job.setting) {
    const [row] = await sql`SELECT value->>'enabled' AS enabled FROM business_settings WHERE key = ${job.setting}`;
    if (row?.enabled !== "true") return { status: "skipped", reason: "staat uit bij Instellingen" };
  }
  const needs = [...(job.needs ?? []), ...("route" in job ? ["CRON_SECRET"] : [])];
  const missing = needs.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    // Without a flag the key is the switch. With the flag on, somebody expects it to work.
    const on = job.flag || job.setting || "route" in job;
    return { status: on ? "failed" : "skipped", reason: `${missing.join(", ")} ontbreekt op Railway` };
  }
  return null;
}

async function callRoute(route: string): Promise<Outcome> {
  const res = await fetch(`${APP}${route}`, {
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    signal: AbortSignal.timeout(ROUTE_TIMEOUT_MS),
  });
  const text = await res.text();
  let body: { ok?: boolean; skipped?: unknown; error?: unknown } | null = null;
  try {
    body = JSON.parse(text);
  } catch {
    // not our route: a login page, a proxy error
  }
  if (!res.ok || !body || body.ok === false) {
    return { status: "failed", reason: `HTTP ${res.status}${body?.error ? `: ${body.error}` : ""}` };
  }
  console.log(`  ${text.slice(0, 200)}`);
  // "already sent today" is a job well done.
  if (typeof body.skipped === "string" && !body.skipped.startsWith("already")) {
    const problem = NOT_SET_UP[body.skipped];
    if (problem) return { status: "failed", reason: problem };
    return { status: "skipped", reason: body.skipped === "disabled" ? "staat uit op Vercel" : body.skipped };
  }
  return { status: "ok" };
}

function runScript(script: string): Promise<Outcome> {
  return new Promise((resolve) => {
    const child = spawn("npx", ["tsx", script], { stdio: ["ignore", "pipe", "pipe"], env: process.env });
    let tail = "";
    for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]] as const) {
      from.on("data", (chunk: Buffer) => {
        to.write(chunk);
        tail = (tail + chunk).slice(-4000);
      });
    }
    child.on("error", (err) => resolve({ status: "failed", reason: `start niet: ${err.message}` }));
    child.on("close", (code) => {
      if (code === 0) return resolve({ status: "ok" });
      const error = tail.split("\n").find((line) => /(\w*Error|crashed|FAILED):/.test(line));
      resolve({ status: "failed", reason: error?.trim().slice(0, 300) ?? `gestopt met code ${code}` });
    });
  });
}

/** Save the outcome. Returns the status before it. */
async function record({ name, label, schedule }: Job, outcome: Outcome): Promise<string | null> {
  const now = new Date().toISOString();
  const state = {
    status: outcome.status,
    reason: "reason" in outcome ? outcome.reason : null,
    lastRunAt: now,
    ...(outcome.status === "ok" ? { lastOkAt: now } : {}),
  };
  const key = `job:${name}`;
  const [row] = await sql`
    WITH before AS (SELECT value->>'status' AS status FROM business_settings WHERE key = ${key})
    INSERT INTO business_settings (key, value)
    VALUES (${key}, ${JSON.stringify({ since: now, label, schedule, ...state })}::jsonb)
    ON CONFLICT (key) DO UPDATE
      SET value = business_settings.value || ${JSON.stringify(state)}::jsonb, updated_at = now()
    RETURNING (SELECT status FROM before) AS before
  `;
  return row?.before ?? null;
}

/** Tell the health page which jobs exist, so it can see one that never ran. */
export async function registerJobs(jobs: Job[]): Promise<void> {
  const since = new Date().toISOString();
  for (const { name, label, schedule } of jobs) {
    await sql`
      INSERT INTO business_settings (key, value)
      VALUES (${`job:${name}`}, ${JSON.stringify({ since, label, schedule })}::jsonb)
      ON CONFLICT (key) DO UPDATE
        SET value = excluded.value || business_settings.value || ${JSON.stringify({ label, schedule })}::jsonb
    `;
  }
  await sql`DELETE FROM business_settings WHERE key LIKE 'job:%' AND key <> ALL(${jobs.map((j) => `job:${j.name}`)})`;
}

export async function runJob(job: Job): Promise<Outcome> {
  let outcome: Outcome;
  try {
    outcome =
      (await blocked(job)) ?? ("route" in job ? await callRoute(job.route) : await runScript(job.script));
  } catch (err) {
    outcome = { status: "failed", reason: err instanceof Error ? err.message : String(err) };
  }
  console.log(`[${new Date().toISOString()}] ${job.name}: ${outcome.status}${"reason" in outcome ? ` (${outcome.reason})` : ""}`);
  // The database can be what is broken: that may not stop the supervisor.
  try {
    const before = await record(job, outcome);
    if (outcome.status === "failed" && before !== "failed") {
      await logError({
        message: `Achtergrondtaak ${job.name} mislukt: ${outcome.reason}`,
        context: { source: "worker", job: job.name },
      });
    }
  } catch (err) {
    console.error(`${job.name}: could not write down the outcome:`, err);
  }
  return outcome;
}
