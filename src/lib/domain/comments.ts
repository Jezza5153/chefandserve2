/**
 * Placement comments — PR-KLANT-0.
 *
 * Structured, visibility-scoped, multi-actor comments. REPLACES the old
 * anti-pattern of appending klant feedback to `placements.notes` (which
 * mixed admin/matching/klant/chef scopes — a privacy leak).
 *
 * Rules (plan correction round 3, #5):
 *   - body trimmed, 1..1000 chars (DB CHECK is the backstop)
 *   - plain text only — renderers NEVER use dangerouslySetInnerHTML
 *   - reads are ownership + visibility filtered:
 *       admin  → all rows
 *       client → visibility='client_visible' (their own shift only)
 *       chef   → visibility='chef_visible' (their own placement only)
 *   - ownership is verified by the CALLER before invoking these (session →
 *     entity), never trusting an id from form data.
 */

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { placementComments, placements } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { tellShiftNews, type ShiftNewsReport } from "@/lib/domain/shift-news";

export type CommentAuthorKind = "client" | "admin" | "chef" | "system";
export type CommentVisibility = "internal" | "client_visible" | "chef_visible";

export type AddCommentArgs = {
  placementId: string;
  authorUserId: string | null;
  authorKind: CommentAuthorKind;
  visibility: CommentVisibility;
  body: string;
  metadata?: Record<string, unknown>;
};

export type AddCommentResult =
  | { ok: true; id: string }
  | { ok: false; error: "empty" | "too-long" | "insert-failed" };

/** Look at the length BEFORE the DB, for a clean error instead of a 500 from the CHECK constraint. */
function lengthProblem(body: string): "empty" | "too-long" | null {
  if (body.length === 0) return "empty";
  return body.length > 1000 ? "too-long" : null;
}

async function insertComment(conn: typeof db | TxConn, args: AddCommentArgs): Promise<string> {
  const [row] = await conn
    .insert(placementComments)
    .values({
      placementId: args.placementId,
      authorUserId: args.authorUserId,
      authorKind: args.authorKind,
      visibility: args.visibility,
      body: args.body,
      metadata: (args.metadata ?? {}) as never,
    })
    .returning();
  return row!.id;
}

const auditOf = ({ placementId, authorUserId, authorKind, visibility }: AddCommentArgs) =>
  stampFromRequest({
    userId: authorUserId ?? undefined,
    action: "placement_comments.created",
    resource: "placement_comments",
    after: { placementId, authorKind, visibility },
  });

function insertFailed(err: unknown): { ok: false; error: "insert-failed" } {
  console.error("[comments] insert failed:", err instanceof Error ? err.message : "unknown");
  return { ok: false, error: "insert-failed" };
}

/** Insert one comment, trimmed. */
export async function addPlacementComment(args: AddCommentArgs): Promise<AddCommentResult> {
  const comment = { ...args, body: args.body.trim() };
  const error = lengthProblem(comment.body);
  if (error) return { ok: false, error };
  try {
    const id = await insertComment(db, comment);
    await recordAuditCore({ ...(await auditOf(comment)), resourceId: id });
    return { ok: true, id };
  } catch (err) {
    return insertFailed(err);
  }
}

/**
 * What the office writes in the thread. The chef or the client it is for hears that it is there;
 * an internal note goes to nobody. `news` says who has heard it and who has not (`newsInWords`).
 *
 * The same words again within two minutes are a second press of the button, or a second tab:
 * "repeated", and nobody hears it twice. A client reads one thread per shift, a chef his own.
 */
export async function sendOfficeMessage(args: {
  placementId: string;
  authorUserId: string;
  visibility: CommentVisibility;
  body: string;
}): Promise<
  | { ok: true; id: string; news: ShiftNewsReport }
  | { ok: false; error: Extract<AddCommentResult, { ok: false }>["error"] | "repeated" }
> {
  const message = { ...args, authorKind: "admin" as const, body: args.body.trim() };
  const error = lengthProblem(message.body);
  if (error) return { ok: false, error };
  const [placement] = await db
    .select({ shiftId: placements.shiftId, was: placements.status })
    .from(placements)
    .where(eq(placements.id, args.placementId));
  if (!placement) return { ok: false, error: "insert-failed" };

  let id: string | null;
  try {
    const audit = await auditOf(message);
    id = await withTx(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`message:${placement.shiftId}`}, 0))`);
      const [said] = await tx
        .select({ id: placementComments.id })
        .from(placementComments)
        .innerJoin(placements, eq(placements.id, placementComments.placementId))
        .where(
          and(
            message.visibility === "client_visible"
              ? eq(placements.shiftId, placement.shiftId)
              : eq(placements.id, message.placementId),
            eq(placementComments.authorKind, message.authorKind),
            eq(placementComments.visibility, message.visibility),
            eq(placementComments.body, message.body),
            sql`${placementComments.createdAt} > now() - interval '2 minutes'`,
          ),
        )
        .limit(1);
      if (said) return null;
      const placed = await insertComment(tx, message);
      await recordAuditCore({ ...audit, resourceId: placed }, tx);
      return placed;
    });
  } catch (err) {
    return insertFailed(err);
  }
  if (!id) return { ok: false, error: "repeated" };

  if (message.visibility === "internal") return { ok: true, id, news: { told: [], notTold: [] } };
  const news = await tellShiftNews(
    message.visibility === "chef_visible" ? "office_message_chef" : "office_message_client",
    { shiftId: placement.shiftId, placements: [{ id: message.placementId, was: placement.was }], message: message.body },
  );
  return { ok: true, id, news };
}

/**
 * Which visibility levels a given viewer kind is allowed to read.
 * Admin sees everything; client + chef see only their own scope.
 */
function visibleScopesFor(viewerKind: CommentAuthorKind): CommentVisibility[] {
  switch (viewerKind) {
    case "admin":
      return ["internal", "client_visible", "chef_visible"];
    case "client":
      return ["client_visible"];
    case "chef":
      return ["chef_visible"];
    case "system":
      return ["internal", "client_visible", "chef_visible"];
  }
}

/**
 * List comments for a placement, filtered by the viewer's allowed
 * visibility scopes. Ownership (does this viewer own this placement /
 * shift?) MUST be verified by the caller before calling this.
 */
export async function listVisibleComments(
  placementId: string,
  viewer: { kind: CommentAuthorKind },
): Promise<(typeof placementComments.$inferSelect)[]> {
  const scopes = visibleScopesFor(viewer.kind);
  return db
    .select()
    .from(placementComments)
    .where(
      and(
        eq(placementComments.placementId, placementId),
        inArray(placementComments.visibility, scopes),
      ),
    )
    .orderBy(asc(placementComments.createdAt));
}
