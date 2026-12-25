/**
 * Oversight read-models for the owner assistant — surface the Restricted data, that the
 * search in notes never finds: the audit trail, chef-document metadata, and privacy
 * requests. ALL metadata-only + permission-gated at the tool layer:
 *   - audit.search       → action/resource/who/when ONLY (never the before/after PII payloads)
 *   - documents.list     → type/status/expiry/verified ONLY (never bytes or a download URL)
 *   - privacy.list       → type/status/due/requester ONLY (never the raw request text)
 */
import { and, desc, eq, gte, ilike, isNull } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, chefDocuments, chefs, emailMessages, payrollBatches, privacyRequests, users } from "@/lib/db/schema";
import { isIdentityPaper } from "@/lib/domain/chef-papers";
import { documentsRunningOut, documentsToCheck } from "@/lib/domain/documents-to-check";
import { partOf } from "@/lib/domain/part-of-list";
import {
  amsterdamDayKey,
  daysBetweenKeys,
  formatDutchDateTime,
  formatDutchDay,
} from "@/lib/dutch-time";
import { PRIVACY_TYPE_LABELS } from "@/lib/privacy-labels";

const DOC_TYPE_NL: Record<string, string> = {
  cv: "CV",
  photo: "foto",
  certificate: "certificaat",
  id_document: "ID-bewijs",
  id_copy_front: "ID (voorkant)",
  id_copy_back: "ID (achterkant)",
  bsn_registration: "BSN-registratie",
  bank_card: "bankpas",
  other: "overig",
};
const DOC_STATUS_NL: Record<string, string> = {
  uploaded: "geüpload",
  needs_review: "te controleren",
  verified: "geverifieerd",
  expired: "verlopen",
  rejected: "afgekeurd",
};
const PRIVACY_STATUS_NL: Record<string, string> = {
  pending: "open", in_progress: "in behandeling", fulfilled: "afgehandeld",
  rejected: "afgewezen", partially_fulfilled: "gedeeltelijk afgehandeld", withdrawn: "ingetrokken",
};
const dt = (d: Date) => formatDutchDateTime(d, { day: "numeric", month: "short", year: "numeric" });
const day = (d: Date | string) => formatDutchDay(d, { day: "numeric", month: "long", year: "numeric" });
/** A payroll period is stored from 00:00 to 23:59 UTC of the days somebody chose. */
const periodDay = (d: Date) => day(d.toISOString().slice(0, 10));
const eur = (cents: number | null) => `€${Math.round((cents ?? 0) / 100).toLocaleString("nl-NL")}`;

export const EMAIL_STATUS_NL: Record<string, string> = {
  queued: "in wachtrij", sent: "verzonden", delivered: "afgeleverd", delivery_delayed: "vertraagd",
  bounced: "gebounced", complained: "spam-klacht", opened: "geopend", clicked: "geklikt", failed: "mislukt",
  suppressed: "niet naar de ontvanger gestuurd",
};
/** The mail did not reach the person, or the person did not want it. */
const EMAIL_PROBLEM = ["bounced", "complained", "failed", "suppressed"];

/** Recent audit entries, optionally filtered. Metadata only — NEVER the before/after payloads. */
export async function searchAudit(args: { resource?: string; resourceId?: string; action?: string; sinceDays?: number; limit: number }) {
  const conds = [];
  if (args.resource) conds.push(eq(auditLog.resource, args.resource));
  if (args.resourceId) conds.push(eq(auditLog.resourceId, args.resourceId));
  if (args.action) conds.push(ilike(auditLog.action, `%${args.action}%`));
  if (args.sinceDays) conds.push(gte(auditLog.createdAt, new Date(Date.now() - args.sinceDays * 86_400_000)));

  const rows = await db
    .select({
      action: auditLog.action,
      resource: auditLog.resource,
      resourceId: auditLog.resourceId,
      at: auditLog.createdAt,
      actor: users.name,
      impersonatorId: auditLog.impersonatorUserId,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.userId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(auditLog.createdAt), auditLog.id)
    .limit(args.limit + 1);

  const shown = rows.map((r) => ({
    action: r.action,
    resource: r.resource,
    resourceId: r.resourceId,
    when: dt(r.at),
    by: r.actor ?? "systeem",
    viaImpersonation: r.impersonatorId != null,
  }));
  return partOf(shown, args.limit);
}

/** Calendar days left. A document or a deadline still counts on its last day, so below 0 it is over. */
const daysLeft = (d: Date) => daysBetweenKeys(amsterdamDayKey(new Date()), amsterdamDayKey(d));

/** A chef's documents — METADATA only (type/status/expiry/verified). Never bytes/URLs, and of an identity paper no file name. */
export async function chefDocumentsForAi(chefId: string) {
  const [chef] = await db.select({ name: chefs.fullName }).from(chefs).where(eq(chefs.id, chefId)).limit(1);
  if (!chef) return null;
  const rows = await db
    .select({
      type: chefDocuments.type,
      filename: chefDocuments.filename,
      status: chefDocuments.status,
      expiresAt: chefDocuments.expiresAt,
      verifiedAt: chefDocuments.verifiedAt,
      clientVisible: chefDocuments.clientVisible,
    })
    .from(chefDocuments)
    .where(and(eq(chefDocuments.chefId, chefId), isNull(chefDocuments.deletedAt)))
    .orderBy(desc(chefDocuments.createdAt));

  const documents = rows.map((r) => {
    let expiry: string | null = null;
    if (r.expiresAt) {
      const left = daysLeft(r.expiresAt);
      expiry = left < 0 ? "verlopen" : left <= 30 ? `verloopt binnenkort (${day(r.expiresAt)})` : day(r.expiresAt);
    }
    return {
      type: DOC_TYPE_NL[r.type] ?? r.type,
      filename: isIdentityPaper(r.type) ? null : r.filename,
      status: DOC_STATUS_NL[r.status] ?? r.status,
      verified: r.verifiedAt != null,
      clientVisible: r.clientVisible,
      expiry,
    };
  });
  return {
    chef: chef.name,
    documents,
    expiringOrExpired: documents.filter((d) => d.expiry === "verlopen" || d.expiry?.startsWith("verloopt")).length,
  };
}

const inDays = (n: number) => `${n} ${n === 1 ? "dag" : "dagen"}`;

/** All chef documents expiring within `days` (or already expired), across ALL chefs — metadata
 *  only, sorted soonest-first. Answers "welke documenten/VOG's verlopen binnenkort?" in one shot
 *  instead of looping documents.list_for_chef per chef. The same list as the office page. */
export async function expiringDocumentsForAi(args: { days: number; limit: number }) {
  const all = await documentsRunningOut(args.days);
  const rows = all.slice(0, args.limit).map(({ chefId, chef, type, status, lastDay, daysLeft: left }) => {
    const on = day(lastDay);
    return {
      chefId,
      chef,
      soort: DOC_TYPE_NL[type] ?? type,
      status: status ? (DOC_STATUS_NL[status] ?? status) : "alleen de datum is bekend, er is geen kopie",
      verloopt: left < 0 ? `verlopen (${on})` : left === 0 ? `${on} (vandaag)` : `${on} (over ${inDays(left)})`,
      verlopen: left < 0,
    };
  });
  return { rows, total: all.length, expired: all.filter((one) => one.daysLeft < 0).length };
}

/** The papers that wait for the office, as on the office page. Kind and days only, never the file. */
export async function documentsToReviewForAi(limit: number) {
  const rows = await documentsToCheck();
  return {
    count: rows.length,
    werkt_binnen_twee_weken: rows.filter((row) => row.nextShift).length,
    documents: rows.slice(0, limit).map(({ chefId, chef, type, waiting, nextShift }) => ({
      chefId,
      chef,
      soort: DOC_TYPE_NL[type] ?? type,
      wacht: waiting === 0 ? "vandaag binnengekomen" : inDays(waiting),
      eerste_dienst: nextShift ? formatDutchDateTime(nextShift) : null,
    })),
  };
}

/** Privacy requests — METADATA only (type/status/due/requester). Never the raw request text. */
export async function listPrivacyRequestsForAi(args: { status?: string; limit: number }) {
  const conds = [];
  if (args.status) conds.push(eq(privacyRequests.status, args.status as (typeof privacyRequests.status.enumValues)[number]));
  const rows = await db
    .select({
      requestId: privacyRequests.id,
      type: privacyRequests.type,
      status: privacyRequests.status,
      dueDate: privacyRequests.dueDate,
      requesterName: privacyRequests.requesterName,
      requesterKind: privacyRequests.requesterKind,
      identityStatus: privacyRequests.identityStatus,
      createdAt: privacyRequests.createdAt,
    })
    .from(privacyRequests)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(privacyRequests.createdAt), privacyRequests.id)
    .limit(args.limit + 1);

  const shown = rows.map((r) => ({
    requestId: r.requestId,
    type: PRIVACY_TYPE_LABELS[r.type] ?? r.type,
    status: PRIVACY_STATUS_NL[r.status] ?? r.status,
    requester: r.requesterName ?? (r.requesterKind ?? "onbekend"),
    identity: r.identityStatus === "verified" ? "geverifieerd" : "nog niet geverifieerd",
    due: r.dueDate ? `${day(r.dueDate)}${daysLeft(r.dueDate) < 0 ? " (verlopen!)" : ""}` : null,
    aangevraagd: day(r.createdAt),
  }));
  return partOf(shown, args.limit);
}

/** Email delivery status — "is mijn mail aan X aangekomen / gebounced?". No bodies (we don't store them). */
export async function emailStatusForAi(args: { toEmail?: string; limit: number }) {
  const rows = await db
    .select({
      to: emailMessages.toEmail,
      template: emailMessages.template,
      eventKey: emailMessages.eventKey,
      status: emailMessages.status,
      error: emailMessages.error,
      lastEventAt: emailMessages.lastEventAt,
      at: emailMessages.createdAt,
    })
    .from(emailMessages)
    .where(args.toEmail ? ilike(emailMessages.toEmail, args.toEmail) : undefined)
    .orderBy(desc(emailMessages.createdAt), emailMessages.id)
    .limit(args.limit + 1);

  const shown = rows.map((r) => ({
    to: r.to,
    soort: r.template ?? r.eventKey ?? "e-mail",
    status: EMAIL_STATUS_NL[r.status] ?? r.status,
    probleem: EMAIL_PROBLEM.includes(r.status) ? (r.error ?? "ja") : null,
    laatst: dt(r.lastEventAt ?? r.at),
  }));
  return partOf(shown, args.limit);
}

const BATCH_STATUS_NL: Record<(typeof payrollBatches.$inferSelect)["status"], string> = {
  draft: "concept",
  exported: "geëxporteerd",
  partially_failed: "deels mislukt",
  corrected: "gecorrigeerd",
  void: "geannuleerd",
};

/** Recent payroll batches — period, status, totals, margin (EUR). Financial; read-only. */
export async function payrollBatchesForAi(limit: number) {
  const rows = await db
    .select({
      batchId: payrollBatches.id,
      periodStart: payrollBatches.periodStart,
      periodEnd: payrollBatches.periodEnd,
      provider: payrollBatches.provider,
      status: payrollBatches.status,
      rowCount: payrollBatches.rowCount,
      chefCost: payrollBatches.totalChefCostCents,
      clientRevenue: payrollBatches.totalClientRevenueCents,
      margin: payrollBatches.totalMarginCents,
      exportedAt: payrollBatches.exportedAt,
      createdAt: payrollBatches.createdAt,
    })
    .from(payrollBatches)
    .orderBy(desc(payrollBatches.createdAt), payrollBatches.id)
    .limit(limit + 1);

  const shown = rows.map((r) => ({
    batchId: r.batchId,
    periode: `${periodDay(r.periodStart)} – ${periodDay(r.periodEnd)}`,
    status: BATCH_STATUS_NL[r.status],
    provider: r.provider,
    regels: r.rowCount,
    omzet: eur(r.clientRevenue),
    loonkosten: eur(r.chefCost),
    tariefmarge: eur(r.margin),
    geexporteerd: r.exportedAt ? day(r.exportedAt) : null,
  }));
  return partOf(shown, limit);
}
