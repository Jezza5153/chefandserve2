/**
 * PR-AVG-2: data-export engine (art. 15 access + art. 20 portability).
 *
 * Three layers, deliberately separated so the redaction logic is testable
 * WITHOUT R2 (the smoke runs the pure functions):
 *
 *   collectUserData(subject)      → pure DB read, ALLOW-LISTED redacted projection
 *   buildExportFiles(data, opts)  → pure file map (README.html + 3 data files)
 *   buildUserDataExport(...)      → zips + uploads to R2 + audits (needs R2)
 *   createExportDownloadLink(...) → presigns on demand (~7d), audits
 *
 * What goes in, table by table, is in `privacy-register.ts`: the same list erasure works from.
 * It is an ALLOW-LIST (we name every exported column), never a deny-list — a new PII column
 * can't leak by default. The rules behind it: docs/privacy/pii-inventory.md §"Redaction rules".
 */

import JSZip from "jszip";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { assertImpersonationAllowed } from "@/lib/domain/impersonation";
import {
  recordAuditCore,
  recordAuditFromRequest,
  stampFromRequest,
} from "@/lib/audit";
import { formatDutchDay } from "@/lib/dutch-time";
import { withTx } from "@/lib/db/tx";
import { chefDocuments, chefExpenseClaims, chefInvoices, privacyRequests } from "@/lib/db/schema";
import {
  EXPORT_DOWNLOAD_TTL_SECONDS,
  getDownloadUrl,
  putObject,
  r2IsConfigured,
} from "@/lib/r2";

import { exportFolder } from "./privacy-files";
import { findRows, legalHolds, readSections, type LegalHold } from "./privacy-register";
import { oneOf, resolveSubject, type DataSubject } from "./privacy-subject";

/* ----- collected data shape ------------------------------------------------ */

export type CollectedExport = {
  generatedAt: string;
  subject: {
    kind: DataSubject["kind"];
    displayName: string | null;
    email: string | null;
    chefId: string | null;
    clientId: string | null;
    userId: string | null;
  };
  /** Section name → array/object of redacted rows the subject is entitled to. */
  sections: Record<string, unknown>;
  /** The same sections in words. */
  labels: Record<string, string>;
  /** Documents need presigned URLs at file-build time — keep r2Key internal. */
  documents: Array<{
    id: string;
    type: string;
    filename: string;
    mimeType: string | null;
    sizeBytes: number | null;
    status: string;
    expiresAt: Date | null;
    createdAt: Date;
    r2Key: string;
  }>;
  legalHolds: LegalHold[];
  /** Human Dutch list of what we stripped + why (proof of art. 15(4) care). */
  redactionsApplied: string[];
  warnings: string[];
};

/* ----- collect (allow-listed projection) ----------------------------------- */

export async function collectUserData(
  subject: DataSubject,
): Promise<CollectedExport> {
  const [found, sections] = await Promise.all([findRows(subject), readSections(subject)]);
  const warnings: string[] = [];
  if (subject.kind === "unknown") {
    warnings.push(
      "Geen gekoppeld chef-/klantprofiel gevonden voor deze aanvrager — alleen account-/verzoekgegevens (indien aanwezig) zijn opgenomen.",
    );
  }
  if (subject.chefIds.length > 1 || subject.clientIds.length > 1 || subject.userIds.length > 1) {
    warnings.push(
      `Bij deze persoon horen ${subject.chefIds.length} chefprofielen, ${subject.clientIds.length} klanten en ${subject.userIds.length} accounts. Alles daarvan zit in het pakket. Controleer of ze echt van deze persoon zijn.`,
    );
  }
  const redactionsApplied = new Set(found.flatMap((f) => f.rule.hidden ?? []));
  if (subject.chefIds.length > 0) {
    redactionsApplied.add(
      "Je gevoelige gegevens (BSN, IBAN, ID-nummer) zijn wél opgenomen en leesbaar: het zijn jouw eigen gegevens (art. 20). Bewaar het pakket veilig.",
    );
  }

  return {
    generatedAt: new Date().toISOString(),
    subject: {
      kind: subject.kind,
      displayName: subject.displayName,
      email: subject.email,
      chefId: subject.chefId,
      clientId: subject.clientId,
      userId: subject.userId,
    },
    sections: Object.fromEntries(sections.map((s) => [s.key, s.data])),
    labels: Object.fromEntries(sections.map((s) => [s.key, s.label])),
    documents: await documentsOf(subject),
    legalHolds: legalHolds(found),
    redactionsApplied: [...redactionsApplied],
    warnings,
  };
}

/** Papers, own invoices and receipts. */
async function documentsOf(p: DataSubject): Promise<CollectedExport["documents"]> {
  const [papers, bills, receipts] = await Promise.all([
    db.select().from(chefDocuments).where(oneOf(chefDocuments.chefId, p.chefIds)),
    db.select().from(chefInvoices).where(oneOf(chefInvoices.chefId, p.chefIds)),
    db.select().from(chefExpenseClaims).where(oneOf(chefExpenseClaims.chefId, p.chefIds)),
  ]);
  const paper = (type: string, row: { id: string; status: string; createdAt: Date }, key: string | null) =>
    key
      ? [{ id: row.id, type, filename: key.split("/").at(-1)!, mimeType: null, sizeBytes: null, status: row.status, expiresAt: null, createdAt: row.createdAt, r2Key: key }]
      : [];
  return [
    ...papers.map(({ id, type, filename, mimeType, sizeBytes, status, expiresAt, createdAt, r2Key }) => ({
      id, type, filename, mimeType, sizeBytes, status, expiresAt, createdAt, r2Key,
    })),
    ...bills.flatMap((b) => paper("factuur", b, b.invoiceR2Key)),
    ...receipts.flatMap((r) => paper("bon", r, r.receiptR2Key)),
  ];
}

/* ----- preview (always before execute) ------------------------------------- */

export type ExportPreview = {
  tablesIncluded: string[];
  /** The same names in words. */
  labels: Record<string, string>;
  rowCounts: Record<string, number>;
  files: string[];
  legalHolds: LegalHold[];
  redactions: string[];
  warnings: string[];
  documentCount: number;
};

export const EXPORT_FILE_NAMES = [
  "README.html",
  "personal-data.json",
  "documents-manifest.json",
  "retained-data-explanation.md",
] as const;

export async function previewUserDataExport(
  subject: DataSubject,
): Promise<ExportPreview> {
  const data = await collectUserData(subject);
  const rowCounts: Record<string, number> = {};
  const tablesIncluded: string[] = [];
  for (const [key, value] of Object.entries(data.sections)) {
    tablesIncluded.push(key);
    rowCounts[key] = Array.isArray(value) ? value.length : value ? 1 : 0;
  }
  if (data.documents.length > 0) {
    tablesIncluded.push("documents");
    rowCounts.documents = data.documents.length;
  }
  return {
    tablesIncluded,
    labels: { ...data.labels, documents: "Bestanden" },
    rowCounts,
    files: [...EXPORT_FILE_NAMES],
    legalHolds: data.legalHolds,
    redactions: data.redactionsApplied,
    warnings: data.warnings,
    documentCount: data.documents.length,
  };
}

/* ----- file builder (pure) ------------------------------------------------- */

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function fmtNl(d: Date | null): string {
  if (!d) return "—";
  return formatDutchDay(d, { day: "numeric", month: "long", year: "numeric" });
}

/**
 * Build the four export files. `presign` is injected so this stays pure +
 * testable: prod passes the real R2 presigner; the smoke passes a stub.
 */
export async function buildExportFiles(
  data: CollectedExport,
  opts: {
    handlerName?: string | null;
    presign?: (r2Key: string) => Promise<string | null>;
  } = {},
): Promise<Record<string, string>> {
  const presign = opts.presign;

  // documents-manifest.json — metadata + (optional) short-lived URLs, never r2Key.
  const manifest = await Promise.all(
    data.documents.map(async (d) => ({
      type: d.type,
      filename: d.filename,
      mimeType: d.mimeType,
      sizeBytes: d.sizeBytes,
      status: d.status,
      expiresAt: d.expiresAt,
      createdAt: d.createdAt,
      downloadUrl: presign ? await presign(d.r2Key) : null,
      downloadNote: presign
        ? "Tijdelijke link — ~7 dagen geldig."
        : "Documenten worden los aangeleverd (geen R2-link beschikbaar).",
    })),
  );

  // personal-data.json — the machine-readable (art. 20) payload.
  const personalData = {
    generatedAt: data.generatedAt,
    subject: data.subject,
    data: data.sections,
  };

  // retained-data-explanation.md — what we keep + why (art. 17 partial / 15(4)).
  const holdsMd =
    data.legalHolds.length === 0
      ? "Er zijn geen gegevens die wij wettelijk moeten bewaren voor deze aanvrager.\n"
      : data.legalHolds
          .map(
            (h) =>
              `- **${h.label}** (${h.count} record(s)) — ${h.reason}\n  - Grondslag: ${h.legalBasis}\n  - Bewaard tot: ${fmtNl(h.retainUntil)}`,
          )
          .join("\n");
  const retainedMd = `# Bewaarde gegevens — uitleg

Onder de AVG mag u vragen om verwijdering (art. 17). Sommige gegevens mogen of
moeten wij echter bewaren op grond van een wettelijke plicht. Hieronder staat
precies wat wij van u bewaren en waarom.

${holdsMd}

Deze gegevens worden niet voor andere doeleinden gebruikt en worden na afloop
van de bewaartermijn alsnog verwijderd.
`;

  // README.html — the human-readable (art. 15) summary.
  const redactionList = data.redactionsApplied
    .map((r) => `<li>${esc(r)}</li>`)
    .join("\n");
  const sectionList = Object.entries(data.sections)
    .map(
      ([k, v]) =>
        `<li><strong>${esc(data.labels[k] ?? k)}</strong>: ${Array.isArray(v) ? `${v.length} record(s)` : "1 record"}</li>`,
    )
    .join("\n");
  const holdsHtml =
    data.legalHolds.length === 0
      ? "<p>Geen wettelijk bewaarde gegevens.</p>"
      : `<ul>${data.legalHolds
          .map(
            (h) =>
              `<li><strong>${esc(h.label)}</strong> (${h.count}) — ${esc(h.reason)} <em>Bewaard tot ${esc(fmtNl(h.retainUntil))}.</em></li>`,
          )
          .join("")}</ul>`;

  const readme = `<!doctype html>
<html lang="nl"><head><meta charset="utf-8">
<title>Uw persoonsgegevens — Chef & Serve</title>
<style>body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:720px;margin:2rem auto;padding:0 1rem;color:#1a1a1a;line-height:1.6}h1,h2{font-family:Georgia,serif}code{background:#f4f4f4;padding:.1rem .3rem;border-radius:3px}.muted{color:#666;font-size:.9rem}</style>
</head><body>
<h1>Uw persoonsgegevens</h1>
<p class="muted">Gegenereerd op ${esc(fmtNl(new Date(data.generatedAt)))} · Betreft: ${esc(data.subject.displayName ?? data.subject.email ?? "onbekend")} · Behandelaar: ${esc(opts.handlerName ?? "Chef & Serve")}</p>

<h2>Wat zit er in dit pakket?</h2>
<ul>
<li><code>personal-data.json</code> — al uw gegevens in machine-leesbaar formaat (art. 20, dataportabiliteit).</li>
<li><code>documents-manifest.json</code> — uw geüploade documenten met tijdelijke downloadlinks.</li>
<li><code>retained-data-explanation.md</code> — wat wij wettelijk moeten bewaren en waarom.</li>
</ul>

<h2>Welke categorieën hebben wij van u?</h2>
<ul>
${sectionList || "<li>Geen gekoppelde gegevens gevonden.</li>"}
</ul>

<h2>Waarvoor gebruiken wij deze gegevens?</h2>
<p>Voor het bemiddelen en plannen van horeca-opdrachten, het verwerken van gewerkte uren en uitbetaling/facturatie, en het voldoen aan onze wettelijke (fiscale) verplichtingen.</p>

<h2>Wat hebben wij weggelaten (en waarom)?</h2>
<p>Om de rechten van anderen te beschermen (art. 15 lid 4 AVG) en om beveiligingsredenen hebben wij het volgende <strong>niet</strong> opgenomen:</p>
<ul>
${redactionList}
</ul>

<h2>Wat bewaren wij wettelijk?</h2>
${holdsHtml}

<p class="muted">Vragen over deze gegevens? Neem contact op met Chef & Serve.</p>
</body></html>`;

  return {
    "README.html": readme,
    "personal-data.json": JSON.stringify(personalData, null, 2),
    "documents-manifest.json": JSON.stringify(manifest, null, 2),
    "retained-data-explanation.md": retainedMd,
  };
}

/* ----- build + store (needs R2) -------------------------------------------- */

export function exportR2Key(requestId: string): string {
  return `${exportFolder(requestId)}export-${Date.now()}.zip`;
}

/**
 * Generate the export package, zip it, store it in R2, stamp the request with
 * the key, and audit. Does NOT change the request status or email the requester
 * — those are deliberate, separate human steps (createExportDownloadLink +
 * decidePrivacyRequest). Blocked unless identity is verified (plan rule #2).
 */
export async function buildUserDataExport(args: {
  requestId: string;
  actorId: string;
  handlerName?: string | null;
}): Promise<
  | { ok: true; key: string; preview: ExportPreview }
  | { ok: false; error: string }
> {
  await assertImpersonationAllowed();
  const [req] = await db
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.id, args.requestId))
    .limit(1);
  if (!req) return { ok: false, error: "Verzoek niet gevonden." };
  if (req.identityStatus !== "verified")
    return { ok: false, error: "Identiteit is niet geverifieerd — export geblokkeerd." };
  if (!r2IsConfigured())
    return { ok: false, error: "R2 is niet geconfigureerd — kan pakket niet opslaan." };

  const subject = await resolveSubject(req);
  const data = await collectUserData(subject);
  const files = await buildExportFiles(data, {
    handlerName: args.handlerName,
    presign: (key) => getDownloadUrl(key, EXPORT_DOWNLOAD_TTL_SECONDS),
  });

  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  const buffer = await zip.generateAsync({ type: "nodebuffer" });

  const key = exportR2Key(args.requestId);
  await putObject(key, buffer, "application/zip");

  // Atomic: record the export key + its audit row together (the R2 upload above
  // is external + already done, so it stays outside the tx).
  const auditBase = await stampFromRequest({
    userId: args.actorId,
    action: "privacy.export_generated",
    resource: "privacy_requests",
    resourceId: args.requestId,
    after: {
      key,
      tables: Object.keys(data.sections),
      documentCount: data.documents.length,
      legalHolds: data.legalHolds.map((h) => `${h.entityType}:${h.count}`),
    },
  });
  await withTx(async (tx) => {
    await tx
      .update(privacyRequests)
      .set({ responseFileKey: key, updatedAt: new Date() })
      .where(eq(privacyRequests.id, args.requestId));
    await recordAuditCore(auditBase, tx);
  });

  const preview = await previewUserDataExport(subject);
  return { ok: true, key, preview };
}

/**
 * Presign the stored export package on demand (~7d). Never a public URL; the
 * link is short-lived and every creation is audited (plan rule #9).
 */
export async function createExportDownloadLink(args: {
  requestId: string;
  actorId: string;
}): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  await assertImpersonationAllowed();
  const [req] = await db
    .select({ key: privacyRequests.responseFileKey })
    .from(privacyRequests)
    .where(eq(privacyRequests.id, args.requestId))
    .limit(1);
  if (!req?.key) return { ok: false, error: "Nog geen exportpakket gegenereerd." };
  if (!r2IsConfigured())
    return { ok: false, error: "R2 is niet geconfigureerd." };

  const url = await getDownloadUrl(req.key, EXPORT_DOWNLOAD_TTL_SECONDS);
  await recordAuditFromRequest({
    userId: args.actorId,
    action: "privacy.export_download_link_created",
    resource: "privacy_requests",
    resourceId: args.requestId,
    after: { key: req.key, ttlSeconds: EXPORT_DOWNLOAD_TTL_SECONDS },
  });
  return { ok: true, url };
}
