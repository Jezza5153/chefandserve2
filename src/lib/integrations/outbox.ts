/**
 * Integration outbox — PR-CHEF-0.
 *
 * The pattern (see plan §"Integration principles"):
 *
 *   1. Business transaction mutates the entity + writes audit_log.
 *   2. AFTER the tx, caller invokes enqueueIntegrationEvent() with a
 *      stable idempotency key. Same key called twice → only one row
 *      (ON CONFLICT (idempotency_key) DO NOTHING).
 *   3. A worker (Railway cron) picks pending rows by (provider, nextAttemptAt)
 *      and delivers externally.
 *   4. Every row ends in a final state: 'sent', 'skipped' (nobody to deliver to, channel
 *      off, too old) or 'failed' (out of attempts). The last two carry a reason in lastError.
 *
 * Why outside the tx: external APIs (Payingit, accounting, calendar, push)
 * fail, time out, or rate-limit. Doing them inside the DB transaction would
 * make every such action fragile. Outbox decouples the user's click from
 * third-party reliability.
 *
 * Idempotency key format: `<eventType>:<entityId>[:<version>]`
 *   - chef.updated:def-456:v3            — version bump if same chef updated again
 */

import { and, eq, inArray, lt, lte, or, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { integrationOutbox } from "@/lib/db/schema";

export type EnqueueArgs = {
  provider: string;
  eventType: string;
  entityType: string;
  entityId: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
};

export type EnqueueResult =
  | { ok: true; outboxId: string; alreadyEnqueued: false }
  | { ok: true; outboxId: null; alreadyEnqueued: true }
  | { ok: false; error: string };

/**
 * Insert one outbox row, atomically deduped by idempotencyKey.
 *
 * Returns:
 *   - alreadyEnqueued=false + outboxId on first call.
 *   - alreadyEnqueued=true on subsequent identical calls (no-op).
 *
 * Never throws on the dedup path — the caller's tx already succeeded; we
 * MUST not blow up the request because of a duplicate enqueue.
 */
export async function enqueueIntegrationEvent(
  args: EnqueueArgs,
): Promise<EnqueueResult> {
  try {
    const result = await db
      .insert(integrationOutbox)
      .values({
        provider: args.provider,
        eventType: args.eventType,
        entityType: args.entityType,
        entityId: args.entityId,
        payloadJson: args.payload,
        idempotencyKey: args.idempotencyKey,
        // defaults: status=pending, attempts=0, nextAttemptAt=now()
      })
      .onConflictDoNothing({ target: integrationOutbox.idempotencyKey })
      .returning({ id: integrationOutbox.id });

    if (result.length === 0) {
      // Conflict → row exists for this idempotency key. Idempotent no-op.
      return { ok: true, outboxId: null, alreadyEnqueued: true };
    }
    return { ok: true, outboxId: result[0].id, alreadyEnqueued: false };
  } catch (err) {
    // Don't surface to caller — caller's business state is already saved.
    // Log + return error so callers can choose to alert if they want.
    // The message of the database repeats every value, so the text of a push too: only which event it was.
    const code = (err as { code?: string; cause?: { code?: string } } | null)?.cause?.code ?? (err as { code?: string } | null)?.code;
    const error = `not stored${code ? ` (${code})` : ""}`;
    console.error(`[outbox] enqueue failed: ${error}, ${args.provider} ${args.eventType} for ${args.entityType} ${args.entityId}`);
    return { ok: false, error };
  }
}

type OutboxRow = typeof integrationOutbox.$inferSelect;

/** A claim holds this long. After that the worker is taken to have died and the row is free. */
const LEASE_MINUTES = 10;
/** Wait after attempt 1, 2, 3… When the list is used up the row stays 'failed'. */
const BACKOFF_MINUTES = [1, 5, 15, 30, 60];
const MAX_ATTEMPTS = BACKOFF_MINUTES.length + 1;

const minutes = (n: number) => sql`make_interval(mins => ${n}::int)`;

/**
 * Worker-side: claim the next batch of due rows for a provider in one statement, so two
 * workers never get the same row. Claiming counts as an attempt: a row that kills its worker
 * runs out of attempts too. `nextAttemptAt` doubles as the end of the claim.
 */
export async function claimPendingBatch(args: {
  provider: string;
  limit?: number;
}): Promise<OutboxRow[]> {
  const due = db.$with("due").as(
    db
      .select({ id: integrationOutbox.id })
      .from(integrationOutbox)
      .where(
        and(
          eq(integrationOutbox.provider, args.provider),
          lte(integrationOutbox.nextAttemptAt, sql`now()`),
          or(
            eq(integrationOutbox.status, "pending"),
            and(
              eq(integrationOutbox.status, "processing"),
              lt(integrationOutbox.attempts, MAX_ATTEMPTS),
            ),
          ),
        ),
      )
      .orderBy(integrationOutbox.nextAttemptAt)
      .limit(args.limit ?? 50)
      .for("update", { skipLocked: true }),
  );
  return db
    .with(due)
    .update(integrationOutbox)
    .set({
      status: "processing",
      attempts: sql`${integrationOutbox.attempts} + 1`,
      nextAttemptAt: sql`now() + ${minutes(LEASE_MINUTES)}`,
    })
    .where(inArray(integrationOutbox.id, db.select({ id: due.id }).from(due)))
    .returning();
}

/** Mark a claimed row as delivered. */
export async function markSent(outboxId: string): Promise<void> {
  await db
    .update(integrationOutbox)
    .set({ status: "sent", sentAt: new Date(), lastError: null })
    .where(eq(integrationOutbox.id, outboxId));
}

/** Close a claimed row that has nobody to go to. Not a failure, and not a delivery either. */
export async function markSkipped(outboxId: string, reason: string): Promise<void> {
  await db
    .update(integrationOutbox)
    .set({ status: "skipped", lastError: reason })
    .where(eq(integrationOutbox.id, outboxId));
}

/** Put a claimed row back for a later attempt, or end it as 'failed' after the last one. */
export async function markFailed(
  row: Pick<OutboxRow, "id" | "attempts">,
  error: string,
): Promise<void> {
  const wait = BACKOFF_MINUTES[row.attempts - 1];
  await db
    .update(integrationOutbox)
    .set({
      status: wait ? "pending" : "failed",
      lastError: error,
      nextAttemptAt: sql`now() + ${minutes(wait ?? 0)}`,
    })
    .where(eq(integrationOutbox.id, row.id));
}

/**
 * End due rows without sending them: the channel is off, or (with `overdueMinutes`) they
 * waited so long that the message is no longer true.
 */
export async function skipWaiting(
  provider: string,
  reason: string,
  overdueMinutes = 0,
): Promise<number> {
  const closed = await db
    .update(integrationOutbox)
    .set({ status: "skipped", lastError: reason })
    .where(
      and(
        eq(integrationOutbox.provider, provider),
        inArray(integrationOutbox.status, ["pending", "processing"]),
        lte(integrationOutbox.nextAttemptAt, sql`now() - ${minutes(overdueMinutes)}`),
      ),
    )
    .returning({ id: integrationOutbox.id });
  return closed.length;
}

/** Admin "retry now" — reset a failed row to pending immediately. */
export async function retryRow(outboxId: string): Promise<void> {
  await db
    .update(integrationOutbox)
    .set({
      status: "pending",
      nextAttemptAt: new Date(),
      lastError: null,
    })
    .where(
      and(
        eq(integrationOutbox.id, outboxId),
        eq(integrationOutbox.status, "failed"),
      ),
    );
}

/** One row of a claimed batch: what became of it. */
export type Delivery = { result: "sent" } | { result: "skipped" | "failed"; reason: string };

/** Messages are about a shift that is close or a spot that is still free. After this they mislead. */
const TOO_LATE_MINUTES = 120;

/**
 * Deliver everything that is due on one channel. Rows go out side by side and each one gets
 * its own ending, so a message that breaks never holds up the rest.
 */
export async function drainChannel(
  provider: string,
  deliver: (row: OutboxRow) => Promise<Delivery>,
): Promise<Record<Delivery["result"], number>> {
  const counts = { sent: 0, skipped: 0, failed: 0 };
  counts.skipped += await skipWaiting(
    provider,
    "Niet verstuurd: het bericht was meer dan 2 uur te laat.",
    TOO_LATE_MINUTES,
  );
  const batch = await claimPendingBatch({ provider });
  // A row whose ending could not be saved keeps its claim, and is free again when that runs out.
  await Promise.allSettled(
    batch.map(async (row) => {
      const done = await deliver(row).catch(
        (err): Delivery => ({ result: "failed", reason: err instanceof Error ? err.message : "onbekende fout" }),
      );
      if (done.result === "sent") await markSent(row.id);
      else if (done.result === "skipped") await markSkipped(row.id, done.reason);
      else await markFailed(row, done.reason);
      counts[done.result]++;
    }),
  );
  return counts;
}
