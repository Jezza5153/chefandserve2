/**
 * Chef-document domain operations.
 *
 * Upload flow (browser direct-to-R2, no proxy):
 *   1. Client calls server action `requestChefDocumentUpload(chefId, filename, mime, size)`
 *   2. Server creates chef_documents row with random id + sanitized r2_key
 *      → returns { uploadUrl, documentId } (uploadUrl is presigned PUT)
 *   3. Browser does PUT uploadUrl with the file body
 *   4. (Optional) Client calls `confirmChefDocumentUpload(documentId)` to mark complete
 *
 * Download:
 *   - always through /api/chef-document/[id]: it checks who asks and writes it down, then
 *     redirects to a short-lived presigned R2 GET
 */

import { and, eq, isNull } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefDocuments } from "@/lib/db/schema";
import { recordAuditFromRequest } from "@/lib/audit";
import {
  chefDocumentKey,
  getUploadUrl,
  isAllowedFile,
  r2IsConfigured,
} from "@/lib/r2";

export type DocumentType =
  | "cv"
  | "photo"
  | "certificate"
  | "id_document"
  | "other"
  // PR-FB-1/2: native onboarding upload types
  | "bsn_registration"
  | "id_copy_front"
  | "id_copy_back"
  | "bank_card";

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
 * Create a chef_documents row + return a presigned PUT URL.
 * The row is created BEFORE the upload (in case browser uploads fail, we
 * have a way to track + retry). A cleanup worker periodically purges rows
 * with no completed upload.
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

  await db.insert(chefDocuments).values({
    id: documentId,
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
    after: { chefId: args.chefId, type: args.type, filename: args.filename },
  });

  return { ok: true, documentId, uploadUrl: url, r2Key, expiresAt };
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
};

export async function listChefDocuments(chefId: string): Promise<ChefDocumentListItem[]> {
  const rows = await db
    .select()
    .from(chefDocuments)
    .where(
      and(eq(chefDocuments.chefId, chefId), isNull(chefDocuments.deletedAt)),
    )
    .orderBy(chefDocuments.createdAt);

  // Without R2 there is nothing to open.
  const canOpen = r2IsConfigured();
  return rows.map((r) => ({
    id: r.id,
    type: r.type as DocumentType,
    filename: r.filename,
    mimeType: r.mimeType,
    sizeBytes: r.sizeBytes,
    downloadUrl: canOpen ? `/api/chef-document/${r.id}` : "",
    createdAt: r.createdAt,
    expiresAt: r.expiresAt ?? null,
    verifiedAt: r.verifiedAt ?? null,
  }));
}

/** Ownership-checked soft-delete for the chef's own documents area (CHEF-PR7). */
export async function deleteOwnChefDocument(args: {
  documentId: string;
  chefId: string;
  actingUserId: string;
}): Promise<{ ok: boolean }> {
  const doc = await db.query.chefDocuments.findFirst({
    where: eq(chefDocuments.id, args.documentId),
  });
  if (!doc || doc.chefId !== args.chefId) return { ok: false }; // auth IS the lookup
  const res = await softDeleteChefDocument(args.documentId, args.actingUserId);
  return { ok: res.ok };
}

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
  if (deleted.length === 0) return { ok: false, error: "Dit document bestaat niet (meer)." };

  await recordAuditFromRequest({
    userId: actingUserId,
    action: "chef_documents.deleted",
    resource: "chef_documents",
    resourceId: documentId,
  });

  return { ok: true };
}
