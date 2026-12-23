/**
 * What still arrives from the old application and request forms (Jotform).
 *
 * `receiveOldForm` is the way in from outside. It is closed unless JOTFORM_WEBHOOK_SECRET is set, and then
 * only open for a delivery with that key in the address (`?key=`). `handleJotformWebhook` does the work, and
 * is also what the administrator calls to process a stored delivery again:
 *   1. Parse the form-encoded body
 *   2. Save the raw payload to webhooks_received (always — debug/replay)
 *   3. Extract structured fields via the jotform.ts mapper
 *   4. Upsert into chef_submissions or client_submissions (idempotent on externalId)
 *   5. Tell the office (best-effort)
 */
import { createHash, timingSafeEqual } from "node:crypto";

import { db } from "@/lib/db/client";
import {
  chefSubmissions,
  clientSubmissions,
  errorLog,
  webhooksReceived,
  type NewChefSubmission,
  type NewClientSubmission,
} from "@/lib/db/schema";
import { mailOfficeAboutLead } from "@/lib/domain/lead-mail";
import {
  ERASED_RESUBMISSION_MARKER,
  findTombstoneByEmail,
} from "@/lib/domain/privacy-subject";
import { amsterdamDayKey } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { recipientsFor } from "@/lib/notifications";
import { checkRateLimit, extractClientIp } from "@/lib/rate-limit";

import {
  extractChefSubmission,
  extractClientSubmission,
  type JotformBody,
} from "./jotform";

/* -------- erased-subject re-import notify ------------------------------ */

/**
 * Tell the privacy-routable admins that an intake arrived from an already-erased
 * email and was QUARANTINED (not auto-materialised). Mirrors the privacy notify
 * pattern in domain/privacy.ts: recipientsFor("privacy_request") → sendEmail →
 * recordEmailMessage. Best-effort: a failure here never fails the webhook 200.
 */
async function notifyErasedResubmission(args: {
  kind: IntakeKind;
  submissionId: string;
  email: string;
}) {
  try {
    const { recipientsFor } = await import("@/lib/notifications");
    const to = await recipientsFor("privacy_request");
    if (to.length === 0) return;
    const { sendEmail } = await import("@/lib/email");
    const { recordEmailMessage } = await import("@/lib/integrations");
    const { createElement } = await import("react");

    const send = await sendEmail({
      to,
      subject: "AVG: gewiste persoon heeft zich opnieuw aangemeld",
      react: createElement(
        "div",
        null,
        createElement(
          "p",
          null,
          "Er kwam een nieuwe aanmelding binnen van een e-mailadres dat eerder is gewist (art. 17).",
        ),
        createElement(
          "p",
          null,
          "De aanmelding is in quarantaine geplaatst en NIET automatisch verwerkt. Beoordeel handmatig of dit een nieuwe, rechtmatige relatie is voordat er gegevens worden vastgelegd.",
        ),
        createElement(
          "p",
          null,
          `Type: ${args.kind === "chef" ? "Chef-aanmelding" : "Klant-aanvraag"} · Bekijk in inbox: ${env.NEXT_PUBLIC_APP_URL}/admin/business/inbox/${args.kind}/${args.submissionId}`,
        ),
      ),
    });
    if (send.ok) {
      for (const addr of to) {
        await recordEmailMessage({
          providerMessageId: send.id,
          toEmail: addr,
          template: "ErasedResubmissionAdminNotice",
          eventKey: "privacy_request",
          entityType: `${args.kind}_submission`,
          entityId: args.submissionId,
        });
      }
    }
  } catch (e) {
    console.error("[intake] notifyErasedResubmission failed:", e);
  }
}

export type IntakeKind = "chef" | "client";

/* -------- the way in from outside -------------------------------------- */

const digest = (text: string) => createHash("sha256").update(text).digest();

/**
 * Somebody still uses the old form, and the office should know. One line a Dutch day, however many
 * arrive, and nothing of what was in it.
 */
async function noteRefused(kind: IntakeKind): Promise<void> {
  const h = digest(`old-form-refused:${amsterdamDayKey(new Date())}`).toString("hex");
  await db
    .insert(errorLog)
    .values({
      id: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`,
      message: "Er komt nog post binnen van het oude formulier.",
      severity: "warning",
      url: `/api/intake/${kind}`,
    })
    .onConflictDoNothing()
    .catch((e) => console.error("[intake] error log failed:", e instanceof Error ? e.message : "unknown"));
}

/** The answer says whether it worked, and never why. */
export async function receiveOldForm(request: Request, kind: IntakeKind): Promise<Response> {
  const answer = (status: number) => Response.json({ ok: status === 200 }, { status });
  // Fail-open: a broken limiter never drops a real delivery.
  try {
    const limit = await checkRateLimit("intake_webhook_ip", extractClientIp(request.headers));
    if (!limit.ok) return answer(429);
  } catch (e) {
    console.error(`[intake/${kind}] rate-limit check failed (fail-open):`, e instanceof Error ? e.message : "unknown");
  }

  const secret = env.JOTFORM_WEBHOOK_SECRET;
  const key = new URL(request.url).searchParams.get("key") ?? "";
  if (!secret || !timingSafeEqual(digest(key), digest(secret))) {
    await noteRefused(kind);
    return answer(secret ? 401 : 410);
  }
  try {
    return answer((await handleJotformWebhook(request, kind)).status);
  } catch (e) {
    console.error(`[intake/${kind}] failed:`, e instanceof Error ? e.message : "unknown");
    return answer(500);
  }
}

/* -------- body parsing ------------------------------------------------- */

/** Parse Jotform's form-encoded body into a flat record. */
async function parseBody(request: Request): Promise<JotformBody> {
  const contentType = request.headers.get("content-type") ?? "";
  // Jotform always sends application/x-www-form-urlencoded or multipart/form-data
  if (
    contentType.includes("form-urlencoded") ||
    contentType.includes("multipart/form-data")
  ) {
    const formData = await request.formData();
    const obj: JotformBody = {};
    for (const [key, value] of formData.entries()) {
      const stringValue = typeof value === "string" ? value : value.name; // File → filename
      if (obj[key] === undefined) {
        obj[key] = stringValue;
      } else if (Array.isArray(obj[key])) {
        (obj[key] as string[]).push(stringValue);
      } else {
        obj[key] = [obj[key] as string, stringValue];
      }
    }
    return obj;
  }
  // Fallback for manual JSON POSTs (e.g. our own testing tools)
  if (contentType.includes("application/json")) {
    try {
      return (await request.json()) as JotformBody;
    } catch {
      return {};
    }
  }
  return {};
}

/* -------- notification ------------------------------------------------- */

async function notifySubmissionReceived(
  kind: IntakeKind,
  submissionId: string,
  summary: {
    name?: string | null;
    email?: string | null;
    notes?: string | null;
  },
) {
  // PR-F1: per-event routing. Admin can change recipients in
  // /admin/system/notifications without a redeploy.
  const event =
    kind === "chef" ? "chef_submission_received" : "client_submission_received";
  const name = summary.name ?? "onbekend";
  await mailOfficeAboutLead({
    lead: { kind, submissionId, name, source: `/api/intake/${kind}` },
    recipients: () => recipientsFor(event),
    subject:
      kind === "chef" ? `🍳 Nieuwe chef-aanmelding: ${name}` : `🏨 Nieuwe klant-aanvraag: ${name}`,
    lines: [
      `Type: ${kind === "chef" ? "Chef-aanmelding (work-with-us)" : "Klant-aanvraag (contact-us)"}`,
      `Naam: ${name}`,
      `E-mail: ${summary.email ?? "—"}`,
      `Notitie: ${summary.notes ?? "—"}`,
      `Bekijk in inbox: ${env.NEXT_PUBLIC_APP_URL}/admin/business/inbox`,
    ],
    eventKey: event,
  });
}

/* -------- handler ------------------------------------------------------ */

export async function handleJotformWebhook(
  request: Request,
  kind: IntakeKind,
): Promise<Response> {
  const body = await parseBody(request);

  // Kept with the payload, minus secrets.
  const safeHeaders: Record<string, string> = {};
  const REDACT_KEYS = new Set(["authorization", "cookie", "proxy-authorization"]);
  request.headers.forEach((value, key) => {
    if (REDACT_KEYS.has(key.toLowerCase())) {
      safeHeaders[key] = "<redacted>";
    } else {
      safeHeaders[key] = value;
    }
  });

  // Step 1: ALWAYS log the raw payload + headers to webhooks_received.
  // Even if we later fail to parse, this row is the recovery point.
  await db.insert(webhooksReceived).values({
    source: "jotform",
    payload: { kind, body },
    headers: safeHeaders,
    processedAt: null,
  });

  // Step 2: extract structured fields
  let row:
    | Omit<NewChefSubmission, "id" | "createdAt" | "updatedAt">
    | Omit<NewClientSubmission, "id" | "createdAt" | "updatedAt">;
  try {
    row =
      kind === "chef"
        ? extractChefSubmission(body)
        : extractClientSubmission(body);
  } catch (e) {
    console.error(`[intake/${kind}] extract failed:`, e);
    return Response.json(
      { ok: false, error: e instanceof Error ? e.message : "extract failed" },
      { status: 400 },
    );
  }

  // Step 2.5: dead re-import guard (AVG art. 17). If this intake's email was
  // already erased, do NOT auto-materialise it. The raw body is already logged
  // to webhooks_received above (recovery point); here we QUARANTINE a submission
  // shell (status 'triaged' + a marker the inbox shows as "needs review") and
  // SKIP the normal master-record upsert, then alert the privacy admins. The
  // normal (non-tombstoned) path below is untouched.
  const subjectEmail = row.email?.trim().toLowerCase() ?? null;
  if (subjectEmail) {
    const tombstone = await findTombstoneByEmail(subjectEmail);
    if (tombstone) {
      // Plain insert (NOT onConflictDoUpdate) so a live record is never
      // refreshed from the erased subject. onConflictDoNothing keeps a Jotform
      // retry idempotent: a second delivery of the same submission is a no-op.
      let quarantinedId: string | undefined;
      if (kind === "chef") {
        const chefRow = row as Omit<NewChefSubmission, "id" | "createdAt" | "updatedAt">;
        const [q] = await db
          .insert(chefSubmissions)
          .values({ ...chefRow, status: "triaged", rejectedReason: ERASED_RESUBMISSION_MARKER })
          .onConflictDoNothing({
            target: [chefSubmissions.source, chefSubmissions.externalId],
          })
          .returning({ id: chefSubmissions.id });
        quarantinedId = q?.id;
      } else {
        const clientRow = row as Omit<NewClientSubmission, "id" | "createdAt" | "updatedAt">;
        const [q] = await db
          .insert(clientSubmissions)
          .values({ ...clientRow, status: "triaged", rejectedReason: ERASED_RESUBMISSION_MARKER })
          .onConflictDoNothing({
            target: [clientSubmissions.source, clientSubmissions.externalId],
          })
          .returning({ id: clientSubmissions.id });
        quarantinedId = q?.id;
      }

      console.warn(
        `[intake/${kind}] erased subject re-submitted — quarantined (geen master-record), submission=${quarantinedId ?? "(bestond al)"}`,
      );

      // Notify privacy admins only on the FIRST capture (a returned row).
      if (quarantinedId) {
        await notifyErasedResubmission({
          kind,
          submissionId: quarantinedId,
          email: subjectEmail,
        });
      }

      // Return 200 (the webhook succeeded) WITHOUT running the normal upsert or
      // the Maarten submission notify.
      return Response.json(
        { ok: true, quarantined: true, kind },
        { status: 200 },
      );
    }
  }

  // Step 3: idempotent upsert (on (source, externalId))
  let id: string;
  let name: string | null | undefined;
  if (kind === "chef") {
    const chefRow = row as Omit<NewChefSubmission, "id" | "createdAt" | "updatedAt">;
    const [inserted] = await db
      .insert(chefSubmissions)
      .values(chefRow)
      .onConflictDoUpdate({
        target: [chefSubmissions.source, chefSubmissions.externalId],
        set: {
          rawPayload: chefRow.rawPayload,
          // Re-extract structured fields in case Jotform sent corrections
          fullName: chefRow.fullName,
          email: chefRow.email,
          phone: chefRow.phone,
          rolesRequested: chefRow.rolesRequested,
          yearsExperience: chefRow.yearsExperience,
          locationPreference: chefRow.locationPreference,
          notes: chefRow.notes,
          updatedAt: new Date(),
        },
      })
      .returning({ id: chefSubmissions.id, fullName: chefSubmissions.fullName });
    id = inserted.id;
    name = inserted.fullName;
  } else {
    const clientRow = row as Omit<NewClientSubmission, "id" | "createdAt" | "updatedAt">;
    const [inserted] = await db
      .insert(clientSubmissions)
      .values(clientRow)
      .onConflictDoUpdate({
        target: [clientSubmissions.source, clientSubmissions.externalId],
        set: {
          rawPayload: clientRow.rawPayload,
          companyName: clientRow.companyName,
          contactName: clientRow.contactName,
          email: clientRow.email,
          phone: clientRow.phone,
          roleRequested: clientRow.roleRequested,
          segment: clientRow.segment,
          dateNeeded: clientRow.dateNeeded,
          headcount: clientRow.headcount,
          location: clientRow.location,
          notes: clientRow.notes,
          updatedAt: new Date(),
        },
      })
      .returning({
        id: clientSubmissions.id,
        companyName: clientSubmissions.companyName,
        contactName: clientSubmissions.contactName,
      });
    id = inserted.id;
    name = inserted.companyName ?? inserted.contactName;
  }

  // Step 4: best-effort Resend notification to Maarten
  await notifySubmissionReceived(kind, id, {
    name,
    email: row.email ?? null,
    notes: row.notes ?? null,
  });

  // Step 5: mark webhook as processed (separate query so the failure path leaves it null)
  // Not strictly necessary in v1; intentionally minimal.

  return Response.json({ ok: true, id, kind }, { status: 200 });
}
