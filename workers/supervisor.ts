/**
 * Supervisor — runs all workers on their cron schedules in one process.
 *
 * Why one process: each worker runs for seconds per day, so a single
 * always-on Railway service ($5/mo) is cheaper and simpler than one service
 * per job with per-service Railway cron config (which requires dashboard clicks).
 *
 * A job is a script here (own `tsx` subprocess, so a crash stays its own) or a route of the
 * app: work that needs `src/`, which this deploy cannot import. `_run.ts` runs it and writes
 * down what came of it for /admin/system/health.
 *
 * Manual run for testing:
 *   npx tsx supervisor.ts --run-now=weekly-digest
 */

import cron from "node-cron";

import { registerJobs, runJob, type Job } from "./_run";

const TIMEZONE = "Europe/Amsterdam";

/** `name` and `schedule` come first and on one line: scripts/gen-docs-state.ts reads them. */
const JOBS: Job[] = [
  { name: "weekly-digest", schedule: "0 8 * * 1", label: "Weekoverzicht per mail", needs: ["RESEND_API_KEY", "RESEND_FROM_EMAIL"], script: "weekly-digest.ts" },
  { name: "error-digest", schedule: "0 7 * * *", label: "Dagelijkse mail met foutmeldingen", needs: ["RESEND_API_KEY", "RESEND_FROM_EMAIL"], script: "error-digest.ts" },
  { name: "embedding-refresh", schedule: "0 3 * * *", label: "Zoeken op betekenis: chefs, klanten en diensten bijwerken", needs: ["OPENAI_API_KEY"], script: "embedding-refresh.ts" },
  { name: "payingit-sync", schedule: "0 17 * * 5", label: "Wekelijkse mail met uren die op uitbetaling wachten (Payingit, proef)", script: "payingit-sync.ts" },
  { name: "generate-recurring-shifts", schedule: "0 4 * * *", label: "Vaste diensten klaarzetten", script: "generate-recurring-shifts.ts" },
  // The hours trust chain: confirmed → completed (endsAt+1h) + draft shift_hours.
  { name: "complete-placements", schedule: "*/30 * * * *", label: "Gewerkte diensten afronden en uren klaarzetten", script: "complete-placements.ts" },
  // After complete-placements has flipped the day's shifts → completed.
  { name: "metrics-snapshot", schedule: "30 0 * * *", label: "Dagcijfers vastleggen", script: "metrics-snapshot.ts" },
  { name: "backup", schedule: "15 1 * * *", label: "Reservekopie van de database", flag: "BACKUP_ENABLED", needs: ["BACKUP_ENCRYPTION_KEY", "BACKUP_R2_BUCKET", "BACKUP_R2_ACCESS_KEY_ID", "BACKUP_R2_SECRET_ACCESS_KEY"], script: "backup.ts" },
  { name: "document-expiry", schedule: "0 6 * * *", label: "Waarschuwen voor documenten die verlopen", script: "document-expiry.ts" },
  { name: "reminders", schedule: "30 6 * * *", label: "Herinneringen volgens de ingestelde regels", flag: "REMINDERS_ENABLED", script: "reminders.ts" },
  // DOUBLE-GATED: RETENTION_ENABLED + RETENTION_DRY_RUN both default safe.
  {
    name: "retention", schedule: "0 2 * * 0",
    label: `Oude gegevens opruimen${process.env.RETENTION_DRY_RUN === "false" ? "" : " (proef: er wordt niets verwijderd)"}`,
    flag: "RETENTION_ENABLED", script: "retention.ts",
  },
  { name: "deliver-outbox", schedule: "*/5 * * * *", label: "Interne berichten afhandelen", script: "deliver-outbox.ts" },
  { name: "hours-reminders", schedule: "0 9 * * *", label: "Herinneren aan openstaande uren", offSwitch: "HOURS_REMINDERS_ENABLED", setting: "hours_reminders", script: "hours-reminders.ts" },
  { name: "availability-reminder", schedule: "0 9 * * 4", label: "Chefs vragen naar hun beschikbaarheid", offSwitch: "AVAILABILITY_REMINDERS_ENABLED", setting: "availability_reminders", script: "availability-reminder.ts" },
  // Hourly: the route sends at the hour the owner chose, and tries again an hour later if that failed.
  { name: "daily-briefing", schedule: "0 * * * *", label: "Dagstart voor de eigenaar", setting: "daily_briefing", route: "/api/cron/daily-briefing" },
  { name: "onboarding-nudge", schedule: "0 9 * * 1", label: "Herinneren aan onvolledige profielen", flag: "ONBOARDING_NUDGE_ENABLED", route: "/api/cron/onboarding-nudge" },
  { name: "ai-watchdog", schedule: "15 8 * * *", label: "Signalen voor kantoor: open diensten, stille chefs, lage cijfers", flag: "AI_WATCHDOG_ENABLED", route: "/api/cron/ai-watchdog" },
  { name: "ai-memory-mining", schedule: "30 3 * * *", label: "Assistent: voorstellen om te onthouden", flag: "AI_MEMORY_MINING_ENABLED", route: "/api/cron/ai-memory-mining" },
  { name: "ai-preplan", schedule: "30 5 * * *", label: "Assistent: conceptrooster voor de komende week", flag: "AI_PREPLAN_ENABLED", route: "/api/cron/ai-preplan" },
  { name: "cv-profiling", schedule: "30 4 * * *", label: "Assistent: profielvoorstellen uit cv's", flag: "CV_AI_PROFILING_ENABLED", route: "/api/cron/cv-profiling" },
  // No flag here: with a channel off the route ends the waiting messages instead of keeping them.
  { name: "push-deliver", schedule: "*/2 * * * *", label: "Push en WhatsApp versturen", route: "/api/cron/deliver-push" },
  { name: "offer-expiry", schedule: "0 */6 * * *", label: "Melden dat een voorstel zonder antwoord is verlopen", flag: "OFFER_EXPIRY_SWEEP_ENABLED", route: "/api/cron/offer-expiry" },
  // On working days, so that somebody is there when a client answers.
  { name: "invoice-reminders", schedule: "0 10 * * 1-5", label: "Klanten herinneren aan facturen die te laat zijn", flag: "INVOICE_REMINDERS_ENABLED", route: "/api/cron/invoice-reminders" },
  { name: "nightly-checks", schedule: "10 5 * * *", label: "Nachtcontrole: verschillen in tarief, conceptfacturen en vergeten uren", flag: "NIGHTLY_CHECKS_ENABLED", route: "/api/cron/nightly-checks" },
  { name: "clockout-digest", schedule: "0 8 * * *", label: "Dagelijks overzicht van opvallende uren", flag: "CLOCKOUT_DIGEST_ENABLED", route: "/api/cron/clockout-digest" },
  { name: "office-reminders", schedule: "*/5 * * * *", label: "Kantoor herinneren aan het eigen lijstje en de agenda", flag: "OFFICE_REMINDERS_ENABLED", route: "/api/cron/office-reminders" },
  // Not at the quarter hours: Vercel calls the same route then, and two at once would both remind.
  { name: "shift-reminders", schedule: "7,22,37,52 * * * *", label: "Chefs herinneren aan hun dienst", flag: "SHIFT_REMINDERS_ENABLED", route: "/api/cron/shift-reminders" },
  // Vercel starts it at 03:00 UTC. This second start costs nothing (unchanged texts are skipped)
  // and writes down whether it works.
  { name: "rag-ingest", schedule: "45 5 * * *", label: "Zoeken in notities en cv's bijwerken", route: "/api/cron/rag-ingest" },
  { name: "health-check", schedule: "*/15 * * * *", label: "Bewaking: waarschuwen als er iets stuk is", route: "/api/cron/health-check" },
];

const log = (line: string) => console.log(`[${new Date().toISOString()}] [supervisor] ${line}`);

/* ----- one-shot manual run ------------------------------------------- */

const RUN_NOW = process.argv
  .find((a) => a.startsWith("--run-now="))
  ?.split("=")[1];

if (RUN_NOW) {
  const job = JOBS.find((j) => j.name === RUN_NOW);
  if (!job) {
    console.error(`Unknown job '${RUN_NOW}'. Known: ${JOBS.map((j) => j.name).join(", ")}`);
    process.exit(1);
  }
  runJob(job).then((outcome) => process.exit(outcome.status === "failed" ? 1 : 0));
} else {
  /* ----- scheduled mode -------------------------------------------- */
  log(`starting in ${TIMEZONE}`);
  for (const job of JOBS) {
    cron.schedule(job.schedule, () => void runJob(job), {
      timezone: TIMEZONE,
    });
    console.log(`  scheduled ${job.name.padEnd(26)} '${job.schedule}'`);
  }

  // Graceful shutdown
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      log(`received ${signal}, exiting`);
      process.exit(0);
    });
  }

  // Every hour again: the database may have been away at the start.
  const register = () =>
    registerJobs(JOBS).then(
      () => log(`heartbeat — ${JOBS.length} jobs scheduled`),
      (err) => console.error("[supervisor] could not register the jobs:", err),
    );
  void register();
  setInterval(register, 60 * 60 * 1000);
}
