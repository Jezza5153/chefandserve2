/**
 * One run of an automatic reminder, safe the first time somebody switches it on.
 *
 * Two settings: `<JOB>_ENABLED` starts the job as a trial, which says who would get what and sends
 * nothing. Only `<JOB>_SEND` as well makes it send. A run skips what is too old and does at most
 * `max`; both are counted in the answer, and the rest goes along with the next run.
 */
type Job = "INVOICE_REMINDERS" | "OFFER_EXPIRY_SWEEP" | "SHIFT_REMINDERS" | "OFFICE_REMINDERS";
type Outcome = "sent" | "already" | "failed";

/** Whether this job really sends, for a sentence that promises a message. */
export const reallySends = (job: Job) =>
  process.env[`${job}_ENABLED`] === "true" && process.env[`${job}_SEND`] === "true";

export async function runReminders<T>(args: {
  /** Name in the settings, such as "INVOICE_REMINDERS". */
  job: Job;
  req: Request;
  max: number;
  /** What is due now, most urgent first, and how much is too old to bother anybody with. */
  find: () => Promise<{ due: T[]; tooOld: number }>;
  /** Who would get what, for the trial. */
  describe: (item: T) => Record<string, unknown> | Promise<Record<string, unknown>>;
  /** `already`: another run was first. */
  send: (item: T) => Promise<Outcome>;
}) {
  // `?dryRun=1` also works while the job is off: look first, then switch it on.
  const look = new URL(args.req.url).searchParams.get("dryRun") === "1";
  if (!look && process.env[`${args.job}_ENABLED`] !== "true") return { ok: true, skipped: "disabled" };

  const { due, tooOld } = await args.find();
  const now = due.slice(0, args.max);
  const counts = { found: due.length + tooOld, tooOld, overLimit: due.length - now.length };

  const sendSetting = `${args.job}_SEND`;
  if (look || process.env[sendSetting] !== "true") {
    return {
      ok: true,
      skipped: `Proef: er zouden er nu ${now.length} uitgaan, er is niets verstuurd. Zet ${sendSetting} op true om echt te versturen.`,
      ...counts,
      wouldSend: now.length,
      // Last, because the worker writes the start of the answer in its log.
      who: await Promise.all(now.map(args.describe)),
    };
  }

  const done: Record<Outcome, number> = { sent: 0, already: 0, failed: 0 };
  for (const item of now) {
    try {
      done[await args.send(item)]++;
    } catch (err) {
      // One that fails may not hold up the rest.
      console.error(`[${args.job}] one failed:`, err instanceof Error ? err.message : "unknown");
      done.failed++;
    }
  }
  if (done.failed > 0 && done.sent === 0) return { ok: false, error: "geen enkele verstuurd", ...counts, ...done };
  return { ok: true, ...counts, ...done };
}
