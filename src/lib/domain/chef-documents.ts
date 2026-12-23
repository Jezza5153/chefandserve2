/**
 * Chef-document domain operations.
 *
 * Upload flow (browser direct-to-R2, no proxy):
 *   1. Client calls server action `requestChefDocumentUpload(chefId, filename, mime, size)`
 *   2. Server creates chef_documents row with random id + sanitized r2_key
 *      → returns { uploadUrl, documentId } (uploadUrl is presigned PUT)
 *   3. Browser does PUT uploadUrl with the file body
 *   4. What a chef sends counts from `countArrivedFiles`, which looks if the file is there
 *
 * Download:
 *   - always through /api/chef-document/[id]: it checks who asks and writes it down, then
 *     redirects to a short-lived presigned R2 GET
 */

import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { withTx } from "@/lib/db/tx";
import { chefDocuments, chefs, users } from "@/lib/db/schema";
import { recordAuditCore, recordAuditFromRequest, stampFromRequest } from "@/lib/audit";
import {
  countingTypes,
  DOCUMENT_LABELS,
  ID_COPIES,
  isIdentityPaper,
  REFUSALS,
  type DocumentStatus,
  type DocumentType,
} from "@/lib/domain/chef-papers";
import { chefsWhoCanLogIn, settleDataRequests } from "@/lib/domain/profile-data-requests";
import { amsterdamDayKey, parseDutchDateTime } from "@/lib/dutch-time";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { createNotification, recordEmailMessage } from "@/lib/integrations";
import {
  chefDocumentKey,
  getUploadUrl,
  isAllowedFile,
  objectExists,
  r2IsConfigured,
} from "@/lib/r2";
import { DocumentRefusedEmail } from "@/emails/DocumentRefusedEmail";

export type { DocumentStatus, DocumentType } from "@/lib/domain/chef-papers";

export type UploadRequestResult =
  | {
      ok: true;
      documentId: string;
      uploadUrl: string;
      r2Key: string;
      expiresAt: Date;
    }
  | { ok: false; error: string };

/** Why nobody can upload anything when the file storage is not set up. For the documents of clients too. */
export const NO_STORAGE = "Documenten opslaan kan nu niet. Laat het de beheerder weten.";

/**
 * Create a chef_documents row + return a presigned PUT URL. The row is there BEFORE the file. From
 * the chef it is on its way until `countArrivedFiles` found the file: marked as deleted since the
 * moment it was made, so no list, gate or question counts it. What the office adds counts at once:
 * the office sees it when it fails.
 */
export async function requestChefDocumentUpload(args: {
  chefId: string;
  type: DocumentType;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
}): Promise<UploadRequestResult> {
  if (!r2IsConfigured()) return { ok: false, error: NO_STORAGE };

  const allowed = isAllowedFile(args.mimeType, args.sizeBytes);
  if (!allowed.ok) return { ok: false, error: allowed.reason };

  const documentId = crypto.randomUUID();
  const r2Key = chefDocumentKey(args.chefId, documentId, args.filename);
  const [chef] = await db.select({ userId: chefs.userId }).from(chefs).where(eq(chefs.id, args.chefId)).limit(1);
  const createdAt = new Date();

  await db.insert(chefDocuments).values({
    id: documentId,
    createdAt,
    deletedAt: chef?.userId === args.uploadedBy ? createdAt : null,
    chefId: args.chefId,
    type: args.type,
    filename: args.filename,
    r2Key,
    mimeType: args.mimeType,
    sizeBytes: args.sizeBytes,
    uploadedBy: args.uploadedBy,
  });

  const { url, expiresAt } = await getUploadUrl(r2Key, args.mimeType);

  await recordAuditFromRequest({
    userId: args.uploadedBy,
    action: "chef_documents.upload_requested",
    resource: "chef_documents",
    resourceId: documentId,
    after: { chefId: args.chefId, type: args.type, ...(isIdentityPaper(args.type) ? {} : { filename: args.filename }) },
  });
  await settleDataRequests(args.chefId);

  return { ok: true, documentId, uploadUrl: url, r2Key, expiresAt };
}

const DAY_MS = 24 * 3600_000;
/** Sent by the chef, and nobody saw the file yet. */
const onItsWay = eq(chefDocuments.deletedAt, chefDocuments.createdAt);

/**
 * What this chef sent counts from the moment the file is there. Call it when the browser says that a
 * file has arrived, and before showing the list, for a browser that could not say it any more.
 */
export async function countArrivedFiles(chefId: string): Promise<void> {
  const mine = and(eq(chefDocuments.chefId, chefId), onItsWay);
  const waiting = await db
    .select({ id: chefDocuments.id, r2Key: chefDocuments.r2Key })
    .from(chefDocuments)
    .where(and(mine, gt(chefDocuments.createdAt, new Date(Date.now() - DAY_MS))))
    .orderBy(desc(chefDocuments.createdAt), chefDocuments.id)
    .limit(10);
  if (waiting.length === 0 || !r2IsConfigured()) return;
  // A storage that is down answers with an error: then the file waits for the next time.
  const there = await Promise.all(waiting.map((doc) => objectExists(doc.r2Key).catch(() => false)));
  const arrived = waiting.filter((_, i) => there[i]).map((doc) => doc.id);
  if (arrived.length === 0) return;
  await db.update(chefDocuments).set({ deletedAt: null }).where(and(mine, inArray(chefDocuments.id, arrived)));
  await settleDataRequests(chefId);
}

/**
 * Return all non-deleted documents for a chef, with the address to open each one.
 */
export type ChefDocumentListItem = {
  id: string;
  type: DocumentType;
  filename: string;
  mimeType: string | null;
  sizeBytes: number | null;
  downloadUrl: string;
  createdAt: Date;
  /** CHEF-PR7: trust signals surfaced on the chef "Mijn documenten" area. */
  expiresAt: Date | null;
  verifiedAt: Date | null;
  /** `paperState` in `chef-papers.ts` says what it means today. */
  status: DocumentStatus;
  /** Written for the chef to read. */
  rejectionReason: string | null;
  /** The login that added it. */
  uploadedBy: string | null;
  /** For the office only. */
  verifiedByName: string | null;
};

export async function listChefDocuments(chefId: string): Promise<ChefDocumentListItem[]> {
  const rows = await db
    .select({ doc: chefDocuments, verifiedByName: sql<string | null>`coalesce(${users.name}, ${users.email})` })
    .from(chefDocuments)
    .leftJoin(users, eq(users.id, chefDocuments.verifiedBy))
    .where(
      and(eq(chefDocuments.chefId, chefId), isNull(chefDocuments.deletedAt)),
    )
    .orderBy(chefDocuments.createdAt, chefDocuments.id);

  // Without R2 there is nothing to open.
  const canOpen = r2IsConfigured();
  return rows.map(({ doc: r, verifiedByName }) => ({
    id: r.id,
    type: r.type as DocumentType,
    filename: r.filename,
    mimeType: r.mimeType,
    sizeBytes: r.sizeBytes,
    downloadUrl: canOpen ? `/api/chef-document/${r.id}` : "",
    createdAt: r.createdAt,
    expiresAt: r.expiresAt ?? null,
    verifiedAt: r.verifiedAt ?? null,
    status: r.status,
    rejectionReason: r.rejectionReason,
    uploadedBy: r.uploadedBy,
    verifiedByName,
  }));
}

/** What the office can still judge. */
const OPEN: DocumentStatus[] = ["uploaded", "needs_review"];

/** Kinds a chef has several of, each its own paper: a newer one does not take the place of an older one. */
const SEVERAL: readonly DocumentType[] = ["certificate", "other"];

/** A newer paper that does the same is waiting or approved, so nobody has to send this one again. */
export function replacedByNewer(
  id: string,
  documents: Pick<ChefDocumentListItem, "id" | "type" | "status" | "expiresAt" | "createdAt">[],
): boolean {
  const doc = documents.find((d) => d.id === id);
  if (!doc || SEVERAL.includes(doc.type)) return false;
  const today = amsterdamDayKey(new Date());
  return documents.some(
    (d) => d.createdAt > doc.createdAt && countingTypes([d], today, { onlyChecked: false }).has(doc.type),
  );
}
const GONE = "Dit document bestaat niet (meer).";

export type DocumentVerdict =
  /** `validUntil` is a Dutch day key, or null when somebody said that there is no last day. Empty is no answer. */
  | { ok: true; validUntil: string | null }
  | { ok: false; why: keyof typeof REFUSALS; explanation: string };

const TYPED_DATE = /\b(?:[0-3]?\d([-./])[01]?\d\1(?:\d{4}|\d\d)|\d{4}-\d\d-\d\d)\b(?![-./]?\d)/g;
/** The number of a document, a BSN, an account or a phone number. A date is none of these. */
function looksLikeNumber(text: string): boolean {
  const rest = text.replace(TYPED_DATE, " ");
  return /\d{8}/.test(rest.replace(/[\s./-]/g, "")) || /\b(?=(?:[a-z]*\d){3})(?=\d*[a-z])[a-z0-9]{8,}\b/i.test(rest);
}

/** The sentence the chef reads, or why it cannot be sent like this. */
function refusalText({ why, explanation }: { why: keyof typeof REFUSALS; explanation: string }) {
  const own = explanation.trim();
  if (!Object.hasOwn(REFUSALS, why)) return { error: "Kies waarom je dit document afkeurt." };
  if (why === "other" && !own) return { error: "Schrijf op waarom je dit document afkeurt." };
  if (own.length > 300) return { error: "Maak de uitleg korter: hooguit 300 tekens." };
  if (looksLikeNumber(own)) {
    return { error: "Haal het nummer uit de uitleg. Zet hier geen BSN of andere persoonsgegevens in." };
  }
  return { reason: why === "other" ? own : own ? `${REFUSALS[why]}. ${own}` : `${REFUSALS[why]}.` };
}

/**
 * The chef hears which kind of paper was refused and why, never the name of the file: a message in the
 * app and a mail. Only when these messages are on, and only a chef who can log in to send a new one.
 * True when the mail went out. It never breaks the judgement it follows.
 */
async function tellRefused(doc: { id: string; chefId: string; type: DocumentType }, reason: string): Promise<boolean> {
  if (env.DOCUMENT_CHEF_MESSAGES_ENABLED !== "true") return false;
  try {
    if (replacedByNewer(doc.id, await listChefDocuments(doc.chefId))) return false;
    if (!(await chefsWhoCanLogIn([doc.chefId])).has(doc.chefId)) return false;
    const [chef] = await db
      .select({ userId: chefs.userId, email: chefs.email, name: chefs.fullName })
      .from(chefs)
      .where(eq(chefs.id, doc.chefId))
      .limit(1);
    if (!chef?.userId) return false;
    const kind = DOCUMENT_LABELS[doc.type];
    await createNotification({
      userId: chef.userId,
      type: "document_refused",
      title: `Niet goedgekeurd: ${kind}`,
      body: `${reason} Zet een nieuw exemplaar bij Mijn documenten.`,
      actionUrl: "/chef/documenten",
      entityType: "chef_document",
      entityId: doc.id,
    });
    if (!chef.email) return false;
    const send = await sendEmail({
      to: chef.email,
      subject: "Een document is niet goedgekeurd — Chef & Serve",
      react: DocumentRefusedEmail({ chefName: chef.name, kind, reason, pageUrl: `${env.NEXT_PUBLIC_APP_URL}/chef/documenten` }),
    });
    if (!send.ok) return false;
    await recordEmailMessage({
      providerMessageId: send.id,
      toEmail: chef.email,
      template: "DocumentRefusedEmail",
      eventKey: "document_refused",
      entityType: "chefs",
      entityId: doc.chefId,
    });
    return true;
  } catch (err) {
    console.error("[chef-documents] telling the chef failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * The office looked at a document: it is right until a date, or it is not right for a reason.
 * One judgement at a time; the second of two colleagues hears that it was done already.
 * `told`: the chef got a mail about the refusal.
 */
export async function reviewChefDocument(args: {
  chefId: string;
  documentId: string;
  actorUserId: string;
  verdict: DocumentVerdict;
}): Promise<{ ok: true; told?: true } | { ok: false; error: string }> {
  const { verdict } = args;
  const mine = and(
    eq(chefDocuments.id, args.documentId),
    eq(chefDocuments.chefId, args.chefId),
    isNull(chefDocuments.deletedAt),
  );
  const [doc] = await db
    .select({ type: chefDocuments.type, r2Key: chefDocuments.r2Key })
    .from(chefDocuments)
    .where(mine)
    .limit(1);
  if (!doc) return { ok: false, error: GONE };

  const now = new Date();
  let set: Partial<typeof chefDocuments.$inferInsert>;
  if (verdict.ok) {
    const lastDay = verdict.validUntil ? parseDutchDateTime(verdict.validUntil, "12:00") : null;
    // Somebody who types 27 in a date field gets the year 27.
    if (verdict.validUntil && (!lastDay || verdict.validUntil < "1900")) {
      return { ok: false, error: "Vul een geldige datum in, met het jaar in vier cijfers." };
    }
    if (!lastDay && ID_COPIES.includes(doc.type)) {
      return { ok: false, error: "Vul in tot wanneer dit identiteitsbewijs geldig is." };
    }
    if (verdict.validUntil === "") {
      return { ok: false, error: "Vul in tot wanneer dit document geldig is, of vink 'Geen einddatum' aan." };
    }
    if (lastDay && amsterdamDayKey(lastDay) < amsterdamDayKey(now)) {
      return { ok: false, error: "Dit document is al verlopen. Keur het af." };
    }
    if (!r2IsConfigured()) return { ok: false, error: NO_STORAGE };
    try {
      if (!(await objectExists(doc.r2Key))) {
        return { ok: false, error: "Dit bestand is nooit aangekomen. Vraag het opnieuw." };
      }
    } catch {
      return { ok: false, error: "Het bestand is nu niet te vinden door een storing. Probeer het straks opnieuw." };
    }
    set = { status: "verified", verifiedAt: now, verifiedBy: args.actorUserId, expiresAt: lastDay, rejectionReason: null };
  } else {
    const { reason, error } = refusalText(verdict);
    if (!reason) return { ok: false, error: error! };
    set = { status: "rejected", verifiedAt: null, verifiedBy: null, expiresAt: null, rejectionReason: reason };
  }

  const stamp = await stampFromRequest({
    userId: args.actorUserId,
    action: verdict.ok ? "chef_documents.approved" : "chef_documents.refused",
    resource: "chef_documents",
    resourceId: args.documentId,
    after: { chefId: args.chefId, type: doc.type },
  });
  const judged = await withTx(async (tx) => {
    const done = await tx
      .update(chefDocuments)
      .set(set)
      .where(and(mine, inArray(chefDocuments.status, OPEN)))
      .returning({ id: chefDocuments.id });
    if (!done.length) return false;
    if (verdict.ok && ID_COPIES.includes(doc.type)) {
      // The last day of the newest ID that was checked: an older one never pulls it back.
      await tx
        .update(chefs)
        .set({
          idExpiresAt: sql`(select max((d.expires_at at time zone 'Europe/Amsterdam')::date) from ${chefDocuments} d
            where d.chef_id = ${args.chefId} and d.deleted_at is null and d.status = 'verified'
              and d.type in ('id_document', 'id_copy_front', 'id_copy_back'))`,
          updatedAt: now,
        })
        .where(eq(chefs.id, args.chefId));
    }
    await recordAuditCore(stamp, tx);
    return true;
  });
  if (!judged) return { ok: false, error: "Iemand anders heeft dit document net beoordeeld." };

  await settleDataRequests(args.chefId);
  const told = set.rejectionReason
    ? await tellRefused({ id: args.documentId, chefId: args.chefId, type: doc.type }, set.rejectionReason)
    : false;
  return { ok: true, ...(told && { told }) };
}

/** A judgement by mistake: the document waits for the office again. The date on the chef stays. */
export async function reopenChefDocument(args: {
  chefId: string;
  documentId: string;
  actorUserId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const stamp = await stampFromRequest({
    userId: args.actorUserId,
    action: "chef_documents.reopened",
    resource: "chef_documents",
    resourceId: args.documentId,
    after: { chefId: args.chefId },
  });
  return withTx(async (tx) => {
    const done = await tx
      .update(chefDocuments)
      .set({ status: "uploaded", verifiedAt: null, verifiedBy: null, expiresAt: null, rejectionReason: null })
      .where(
        and(
          eq(chefDocuments.id, args.documentId),
          eq(chefDocuments.chefId, args.chefId),
          isNull(chefDocuments.deletedAt),
          inArray(chefDocuments.status, ["verified", "rejected", "expired"]),
        ),
      )
      .returning({ id: chefDocuments.id });
    if (!done.length) return { ok: false as const, error: "Dit document staat al open of bestaat niet meer." };
    await recordAuditCore(stamp, tx);
    return { ok: true as const };
  });
}

/**
 * A chef takes away a document of their own that nobody approved.
 * `checked`: the office approved it. `office`: somebody else added it. `gone`: not there (any more).
 */
export async function deleteOwnChefDocument(args: {
  documentId: string;
  chefId: string;
  actingUserId: string;
}): Promise<{ ok: true } | { ok: false; reason: "checked" | "office" | "gone" }> {
  const own = and(
    eq(chefDocuments.id, args.documentId),
    eq(chefDocuments.chefId, args.chefId), // auth IS the lookup
    isNull(chefDocuments.deletedAt),
  );
  const deleted = await db
    .update(chefDocuments)
    .set({ deletedAt: new Date() })
    .where(and(own, eq(chefDocuments.uploadedBy, args.actingUserId), isNull(chefDocuments.verifiedAt)))
    .returning({ id: chefDocuments.id });
  if (deleted.length === 0) {
    const [doc] = await db.select({ uploadedBy: chefDocuments.uploadedBy }).from(chefDocuments).where(own).limit(1);
    if (!doc) return { ok: false, reason: "gone" };
    return { ok: false, reason: doc.uploadedBy === args.actingUserId ? "checked" : "office" };
  }
  await recordDeleted(args.documentId, args.actingUserId);
  return { ok: true };
}

const recordDeleted = (documentId: string, userId: string) =>
  recordAuditFromRequest({
    userId,
    action: "chef_documents.deleted",
    resource: "chef_documents",
    resourceId: documentId,
  });

/**
 * Soft-delete a chef document. The R2 object stays for now — a future
 * cleanup worker can purge soft-deleted docs older than 90 days.
 */
export async function softDeleteChefDocument(
  documentId: string,
  actingUserId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const deleted = await db
    .update(chefDocuments)
    .set({ deletedAt: new Date() })
    .where(and(eq(chefDocuments.id, documentId), isNull(chefDocuments.deletedAt)))
    .returning({ id: chefDocuments.id });
  if (deleted.length === 0) return { ok: false, error: GONE };

  await recordDeleted(documentId, actingUserId);

  return { ok: true };
}
