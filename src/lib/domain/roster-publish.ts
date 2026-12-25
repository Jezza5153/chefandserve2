/**
 * Planbord "Publiceer" — commit a week's DRAFT placements to the chefs + klanten.
 *
 * Walks every draft placement whose shift starts in [startUtc, endUtc):
 *   1. RE-VALIDATES at commit time (a concept built days ago can go stale): the
 *      shift must not be cancelled, and `checkPlacement` may find nothing that
 *      stands in the way. An offer for another shift counts as well.
 *   2. Atomically flips draft → proposed (guarded `WHERE status = 'draft'`, so a
 *      concurrent publish/remove can never double-fire the mails), recomputes the
 *      shift status and audits the publish.
 *   3. Sends one mail per chef and per klant for the whole period.
 *
 * Stale/conflicting drafts are SKIPPED (left as draft) and returned so the
 * planbord can surface "2 concepten conflicteren — fix eerst". One transaction
 * per draft, so one stale draft never holds back the rest.
 */
import { and, asc, eq, gte, inArray, lt, type SQL } from "drizzle-orm";

import { ChefWeekPlanningEmail } from "@/emails/ChefWeekPlanningEmail";
import { KlantWeekPlanningEmail } from "@/emails/KlantWeekPlanningEmail";
import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { buildIcs, placementUid } from "@/lib/calendar/ics";
import { db } from "@/lib/db/client";
import { withTx } from "@/lib/db/tx";
import { chefs, clients, placements, shifts } from "@/lib/db/schema";
import { clientAddress, shiftAddress } from "@/lib/domain/chef-today";
import { recipientsForClient } from "@/lib/domain/client-recipients";
import { takeConceptsOff, type TakenConcept } from "@/lib/domain/concept-rows";
import {
  checkPlacement,
  lockForPlacement,
  onScreen,
  standsInTheWay,
  type Finding,
  type FindingKind,
} from "@/lib/domain/placement-guard";
import { recomputeShiftStatus } from "@/lib/domain/shift-status";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import { formatDutchDay } from "@/lib/dutch-time";
import { sendEmail, formatShiftWhen, officeContact } from "@/lib/email";
import { env } from "@/lib/env";
import { createNotification, recordEmailMessage } from "@/lib/integrations";
import { formatChefRole } from "@/lib/labels";

export type PublishSkip = {
  placementId: string;
  chefName: string;
  reason: "blocked" | "conflict" | "klant_blocked" | "office_rule" | "full" | "shift_cancelled" | "papers" | "working_time";
  /** Everything that stands in the way, in words for the office. */
  label: string;
};

function skipReason(kind: FindingKind): PublishSkip["reason"] {
  switch (kind) {
    case "away":
      return "blocked";
    case "overlap":
      return "conflict";
    case "client_blocked":
      return "klant_blocked";
    case "full":
    case "office_rule":
    case "papers":
      return kind;
    default:
      return "working_time";
  }
}
const inWords = (findings: Finding[]) => findings.map(onScreen).join("; ");

export type PublishResult = {
  /** Drafts flipped → proposed (chef + klant notified). */
  published: number;
  /** Drafts left untouched because they went stale — show these to the planner. */
  skipped: PublishSkip[];
  /** Published, but with something the planner should know. */
  warned: { placementId: string; chefName: string; label: string }[];
  /** Total drafts considered in the period. */
  total: number;
};

export async function publishDraftsForPeriod(args: {
  startUtc: Date;
  endUtc: Date;
  actorUserId: string;
}): Promise<PublishResult> {
  const drafts = await db
    .select({
      placementId: placements.id,
      chefId: placements.chefId,
      chefName: chefs.fullName,
      shiftId: shifts.id,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .where(
      and(
        eq(placements.status, "draft"),
        gte(shifts.startsAt, args.startUtc),
        lt(shifts.startsAt, args.endUtc),
      ),
    )
    .orderBy(asc(shifts.startsAt), asc(chefs.fullName), asc(placements.id));

  const skipped: PublishSkip[] = [];
  const warned: PublishResult["warned"] = [];
  const publishedIds: string[] = [];
  let published = 0;

  for (const d of drafts) {
    // Atomic flip draft → proposed. The WHERE guard means a concurrent
    //    publish/remove resolves to 0 rows here instead of double-notifying.
    //    An offer from a published week has no deadline: a stamp left over from an
    //    earlier offer to this chef would make the new one expired at once.
    const now = new Date();
    const outcome = await withTx(async (tx): Promise<"gone" | Finding[] | Pick<PublishSkip, "reason" | "label">> => {
      await lockForPlacement(tx, d);
      const [shift] = await tx.select({ status: shifts.status }).from(shifts).where(eq(shifts.id, d.shiftId));
      if (shift?.status === "cancelled") return { reason: "shift_cancelled", label: "dienst is geannuleerd" };
      // No override on the bulk path: a chef who really must go passes through the shift page.
      const found =
        (await checkPlacement(tx, d.shiftId, [d.chefId], { alsoCount: ["proposed"] })).get(d.chefId) ?? [];
      const blocking = found.filter(standsInTheWay);
      if (blocking.length > 0) return { reason: skipReason(blocking[0]!.kind), label: inWords(blocking) };
      const flipped = await tx
        .update(placements)
        .set({
          status: "proposed",
          proposedAt: now,
          proposedBy: args.actorUserId,
          expiresAt: null,
          seenAt: null,
          changedFrom: null,
          beforeDraft: null,
          updatedAt: now,
        })
        .where(and(eq(placements.id, d.placementId), eq(placements.status, "draft")))
        .returning({ id: placements.id });
      if (flipped.length === 0) return "gone"; // concurrently published or removed
      await recomputeShiftStatus(d.shiftId, tx);
      await recordAuditCore(
        {
          userId: args.actorUserId,
          action: "placements.publish",
          resource: "placements",
          resourceId: d.placementId,
          after: { shiftId: d.shiftId, chefId: d.chefId },
        },
        tx,
      );
      return found;
    });
    if (outcome === "gone") continue;
    const row = { placementId: d.placementId, chefName: d.chefName };
    if (!Array.isArray(outcome)) {
      skipped.push({ ...row, ...outcome });
      continue;
    }
    if (outcome.length > 0) warned.push({ ...row, label: inWords(outcome) });

    // Notifications go out as ONE weekly digest per chef + per klant AFTER
    //    the loop — not N per-placement mails.
    publishedIds.push(d.placementId);
    published++;
  }

  // ONE weekly digest per chef + per klant (each with a .ics for their calendar) —
  // best-effort; a mail failure must never undo the publish.
  if (publishedIds.length > 0) {
    await sendWeekDigests(publishedIds, args.startUtc).catch((e) =>
      console.error("[publish] week digests failed:", e),
    );
  }

  return { published, skipped, warned, total: drafts.length };
}

/**
 * Take a single concept off the planbord. It can NEVER touch a published (proposed/accepted/
 * confirmed) placement: that path is the change/cancel REQUEST flow, never a silent delete.
 * An older answer of this chef comes back. Gives the concept that was there, or nothing.
 */
export const removeDraftPlacement = (args: { placementId: string; actorUserId: string; by?: string }): Promise<TakenConcept[]> =>
  takeOff(args.actorUserId, "placements.draft_removed", and(
    eq(placements.id, args.placementId),
    // Only the one that this person put there.
    args.by ? eq(placements.proposedBy, args.by) : undefined,
  )!);

/** "Wis concepten": the same for every concept in a period. */
export const clearDraftsForPeriod = (args: { startUtc: Date; endUtc: Date; actorUserId: string }): Promise<TakenConcept[]> =>
  takeOff(args.actorUserId, "placements.drafts_cleared", inArray(
    placements.shiftId,
    db
      .select({ id: shifts.id })
      .from(shifts)
      .where(and(gte(shifts.startsAt, args.startUtc), lt(shifts.startsAt, args.endUtc))),
  ));

async function takeOff(userId: string, action: string, which: SQL): Promise<TakenConcept[]> {
  const stamped = await stampFromRequest({ userId, action, resource: "placements" });
  return withTx(async (tx) => {
    const taken = await takeConceptsOff(tx, which);
    if (taken.length === 0) return taken;
    const concepts = taken.map(({ placementId, shiftId, chefId }) => ({ placementId, shiftId, chefId }));
    await recordAuditCore({ ...stamped, resourceId: taken.length === 1 ? taken[0]!.placementId : null, before: { concepts } }, tx);
    return taken;
  });
}

/**
 * Batch-confirm — flip every ACCEPTED placement in the period → confirmed (the
 * planner's "bevestig alle geaccepteerde" once chefs have said yes). Reuses the
 * tested transitionPlacement (atomic terminal guard + audit + shift recompute +
 * the chef + klant confirmation mails). Sequential + best-effort; a stale row
 * just no-ops (changed=false).
 */
export type ConfirmResult = {
  confirmed: number;
  total: number;
  blocked: number;
  /** The blocked ones, with everything that stands in the way in words for the office. */
  skipped: { placementId: string; chefName: string; label: string }[];
  /** Confirmed, but with something the planner should know. */
  warned: PublishResult["warned"];
};

export async function confirmAcceptedForPeriod(args: {
  startUtc: Date;
  endUtc: Date;
  actorUserId: string;
}): Promise<ConfirmResult> {
  const accepted = await db
    .select({ placementId: placements.id, chefName: chefs.fullName })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .where(
      and(
        eq(placements.status, "accepted"),
        gte(shifts.startsAt, args.startUtc),
        lt(shifts.startsAt, args.endUtc),
      ),
    )
    .orderBy(asc(shifts.startsAt), asc(chefs.fullName), asc(placements.id));
  let confirmed = 0;
  const skipped: ConfirmResult["skipped"] = [];
  const warned: ConfirmResult["warned"] = [];
  for (const a of accepted) {
    // No override possible in a batch (no human reason): a chef with something in the way is
    // SKIPPED, and named so the planner can see it rather than it vanishing silently.
    const res = await transitionPlacement({
      placementId: a.placementId,
      newStatus: "confirmed",
      actorUserId: args.actorUserId,
      expectedStatus: "accepted", // house rule (matches the 3 sibling confirm callers): a row that
      // changed since the select resolves to changed:false, never a duplicate mail-cascade.
    });
    if (res.ok && res.changed) {
      confirmed++;
      if (res.warnings?.length) warned.push({ ...a, label: res.warnings.join("; ") });
    } else if (!res.ok && res.reason === "blocked") skipped.push({ ...a, label: (res.blockers ?? []).join("; ") });
  }
  return { confirmed, total: accepted.length, blocked: skipped.length, skipped, warned };
}

/* ----- weekly publish digests (PR-PLANBORD-2) ------------------------------ */

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const arr = m.get(k);
    if (arr) arr.push(r);
    else m.set(k, [r]);
  }
  return m;
}

function weekLabelOf(startUtc: Date): string {
  return `week van ${formatDutchDay(startUtc, { day: "numeric", month: "long" })}`;
}

/**
 * After a publish, send ONE digest per chef + ONE per klant for the period — the
 * chef gets their week with the address and the chef-visible details, and the contact on site only
 * after a yes (`onsite-contact.ts`), in the portal; the klant gets the proposed chefs and the number of the office,
 * not of a chef who still has to say yes. Each carries a .ics so they drop the week into
 * their calendar. AVG: the chef-facing details come from `chef_visible_notes`, never the
 * internal `notes`.
 * Best-effort — every send is independent and never throws back into publish.
 */
async function sendWeekDigests(placementIds: string[], startUtc: Date): Promise<void> {
  const rows = await db
    .select({
      placementId: placements.id,
      chefId: chefs.id,
      chefName: chefs.fullName,
      chefEmail: chefs.email,
      chefUserId: chefs.userId,
      shiftId: shifts.id,
      shiftStart: shifts.startsAt,
      shiftEnd: shifts.endsAt,
      role: shifts.roleNeeded,
      place: { location: shifts.location, city: shifts.city },
      clientPlace: clientAddress,
      details: shifts.chefVisibleNotes,
      clientId: clients.id,
      companyName: clients.companyName,
      contactName: clients.contactName,
      clientUserId: clients.userId,
    })
    .from(placements)
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(inArray(placements.id, placementIds))
    .orderBy(asc(shifts.startsAt), asc(chefs.fullName), asc(placements.id));
  if (rows.length === 0) return;

  const weekLabel = weekLabelOf(startUtc);
  const app = env.NEXT_PUBLIC_APP_URL;
  const officePhone = officeContact().phone;

  // ----- per chef: their week + adres + details + .ics -----
  for (const [chefId, sorted] of groupBy(rows, (r) => r.chefId)) {
    const c0 = sorted[0];
    const ics = buildIcs({
      calendarName: `Chef & Serve — ${weekLabel}`,
      events: sorted.map((s) => ({
        uid: placementUid(s.placementId),
        summary: `${formatChefRole(s.role)} bij ${s.companyName ?? "klant"}`,
        description: s.details ?? undefined,
        location: shiftAddress(s.place, s.clientPlace) ?? undefined,
        startsAt: new Date(s.shiftStart),
        endsAt: new Date(s.shiftEnd),
        status: "TENTATIVE" as const,
      })),
    });
    if (c0.chefEmail) {
      const send = await sendEmail({
        to: c0.chefEmail,
        subject: `Laat weten of je kunt: je diensten voor ${weekLabel}`,
        react: ChefWeekPlanningEmail({
          chefName: c0.chefName,
          weekLabel,
          shifts: sorted.map((s) => ({
            when: formatShiftWhen(s.shiftStart, s.shiftEnd),
            klant: s.companyName ?? "Klant",
            role: formatChefRole(s.role),
            location: shiftAddress(s.place, s.clientPlace),
            details: s.details,
          })),
          portalUrl: `${app}/chef`,
        }),
        attachments: [{ filename: "planning-week.ics", content: Buffer.from(ics, "utf-8") }],
      });
      if (send.ok) {
        await recordEmailMessage({
          providerMessageId: send.id,
          toEmail: c0.chefEmail,
          template: "ChefWeekPlanningEmail",
          eventKey: "week_planning",
          entityType: "chefs",
          entityId: chefId,
          userId: c0.chefUserId ?? undefined,
        });
      }
    }
    if (c0.chefUserId) {
      await createNotification({
        userId: c0.chefUserId,
        type: "week_published",
        title: `Je planning · ${weekLabel}`,
        body: `${sorted.length} ${sorted.length === 1 ? "dienst" : "diensten"} voorgesteld. Laat in het portaal weten of je kunt.`,
        actionUrl: "/chef",
        entityType: "chefs",
        entityId: chefId,
      });
    }
  }

  // ----- per klant: their week + the proposed chefs + .ics -----
  for (const [clientId, sorted] of groupBy(rows, (r) => r.clientId)) {
    const c0 = sorted[0];
    const to = await recipientsForClient(clientId, "chef_proposed");
    const ics = buildIcs({
      calendarName: `Chef & Serve — ${c0.companyName ?? "planning"}`,
      events: sorted.map((s) => ({
        uid: placementUid(s.placementId),
        // A calendar keeps what it once read, so no name before a yes (as in client/calendar.ics).
        summary: `${formatChefRole(s.role)}: Chef voorgesteld`,
        location: shiftAddress(s.place, s.clientPlace) ?? undefined,
        startsAt: new Date(s.shiftStart),
        endsAt: new Date(s.shiftEnd),
        status: "TENTATIVE" as const,
      })),
    });
    if (to.length > 0) {
      const send = await sendEmail({
        to,
        subject: `Voorgestelde chefs voor ${weekLabel}`,
        react: KlantWeekPlanningEmail({
          contactName: c0.contactName,
          companyName: c0.companyName ?? "Klant",
          weekLabel,
          shifts: sorted.map((s) => ({
            when: formatShiftWhen(s.shiftStart, s.shiftEnd),
            role: formatChefRole(s.role),
            chefName: s.chefName,
          })),
          officePhone,
          hubUrl: `${app}/client`,
        }),
        attachments: [{ filename: "planning-week.ics", content: Buffer.from(ics, "utf-8") }],
      });
      if (send.ok) {
        for (const addr of to) {
          await recordEmailMessage({
            providerMessageId: send.id,
            toEmail: addr,
            template: "KlantWeekPlanningEmail",
            eventKey: "week_planning",
            entityType: "clients",
            entityId: clientId,
          });
        }
      }
    }
    if (c0.clientUserId) {
      const count = new Set(sorted.map((s) => s.shiftId)).size;
      await createNotification({
        userId: c0.clientUserId,
        type: "week_published",
        title: `Voorgestelde chefs · ${weekLabel}`,
        body: `Voor ${count} ${count === 1 ? "dienst" : "diensten"} is een chef voorgesteld. Je krijgt bericht zodra een chef bevestigd is.`,
        actionUrl: "/client",
        entityType: "clients",
        entityId: clientId,
      });
    }
  }
}
