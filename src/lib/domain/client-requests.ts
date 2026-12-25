/**
 * Stage-1 klant staff request (PR-K2-1). The native replacement for the Jotform
 * "Horecapersoneel aanvragen" client form. Writes a client_submissions row
 * (source 'native_request') — NOT a client. The office triages it in the inbox
 * and, after contact, converts it to a client + shift.
 *
 * The form is fully admin-editable (custom fields) in /admin/business/forms. We
 * read the well-known field keys (full_name/company/email/phone/role_sought/
 * segment/date_needed/headcount/city/message) into structured submission columns;
 * everything submitted is also kept in raw_payload so admin-added questions are
 * never lost.
 *
 * Mirrors src/lib/domain/applications.ts (the chef-side native apply).
 */

import { db } from "@/lib/db/client";
import { clientSubmissions } from "@/lib/db/schema";
import { keptApart, tellPrivacyAboutReturn } from "@/lib/domain/erased-resubmission";
import { flattenFields, getPublishedForm } from "@/lib/domain/forms";
import { confirmLeadToSender, mailOfficeAboutLead, type Lead } from "@/lib/domain/lead-mail";
import { requestRoleLabel } from "@/lib/domain/request-role";
import type { FormSubmitValue } from "@/lib/forms/types";
import { validateForm } from "@/lib/forms/validation";
import { recipientsForForm } from "@/lib/notifications";
import { cleanOrigin } from "@/lib/origin";

export const CLIENT_REQUEST_FORM_SLUG = "client-request";

const MAX_FIELD_LEN = 2000;

function str(v: FormSubmitValue): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s.slice(0, MAX_FIELD_LEN) : null;
}

/** Parse a headcount value to a sane positive integer, or null. */
function toHeadcount(v: FormSubmitValue): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : parseInt(String(v).replace(/[^\d]/g, ""), 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 9999) : null;
}

export async function submitClientRequest(args: {
  values: Record<string, FormSubmitValue>;
  /** Where the visitor came from, as the browser sent it. */
  origin?: unknown;
}): Promise<
  | { ok: true; submissionId: string }
  | { ok: false; error: string; fieldErrors?: Record<string, string> }
> {
  const form = await getPublishedForm(CLIENT_REQUEST_FORM_SLUG);
  if (!form) return { ok: false, error: "no-form" };

  const fields = flattenFields(form);
  const fieldErrors = validateForm(fields, args.values);
  if (Object.keys(fieldErrors).length > 0) return { ok: false, error: "validation", fieldErrors };

  // Harden this PUBLIC endpoint: keep only known form-field keys in raw_payload
  // and clamp string length — defends against direct POSTs with junk / oversized
  // / unexpected keys (storage abuse + accidental over-collection).
  const allowedKeys = new Set(fields.map((f) => f.key));
  const sanitized: Record<string, FormSubmitValue> = {};
  for (const [k, val] of Object.entries(args.values)) {
    if (!allowedKeys.has(k)) continue;
    sanitized[k] =
      typeof val === "string"
        ? val.slice(0, MAX_FIELD_LEN)
        : Array.isArray(val)
          ? val.slice(0, 50).map((x) => String(x).slice(0, MAX_FIELD_LEN))
          : val;
  }

  const email = str(args.values.email)?.toLowerCase() ?? null;
  const apart = await keptApart(email);

  const [row] = await db
    .insert(clientSubmissions)
    .values({
      externalId: `native_${crypto.randomUUID()}`,
      source: "native_request",
      rawPayload: sanitized,
      companyName: str(args.values.company),
      contactName: str(args.values.full_name),
      email,
      phone: str(args.values.phone),
      roleRequested: str(args.values.role_sought),
      segment: str(args.values.segment),
      dateNeeded: str(args.values.date_needed),
      headcount: toHeadcount(args.values.headcount),
      location: str(args.values.city),
      notes: str(args.values.message),
      origin: cleanOrigin(args.origin),
      status: "new",
      ...apart,
    })
    .returning({ id: clientSubmissions.id });

  // The sender sees the same page as everybody: it does not tell who was erased.
  if (apart) {
    await tellPrivacyAboutReturn({ kind: "client", submissionId: row.id, source: "/horeca-personeel-aanvragen" });
    return { ok: true, submissionId: row.id };
  }

  const fullName = str(args.values.full_name);
  const company = str(args.values.company) ?? fullName ?? "onbekend";
  const lead: Lead = {
    kind: "client",
    submissionId: row.id,
    name: company,
    source: "/horeca-personeel-aanvragen",
  };
  await mailOfficeAboutLead({
    lead,
    recipients: () => recipientsForForm(CLIENT_REQUEST_FORM_SLUG, "client_submission_received"),
    subject: `🏨 Nieuwe klant-aanvraag: ${company}`,
    lines: [
      "Nieuwe aanvraag via /horeca-personeel-aanvragen.",
      `Bedrijf: ${company}`,
      `Contact: ${fullName ?? "—"}`,
      `E-mail: ${email ?? "—"}`,
      `Telefoon: ${str(args.values.phone) ?? "—"}`,
      `Zoekt: ${requestRoleLabel(str(args.values.role_sought))} · ${str(args.values.headcount) ?? "?"} pers.`,
      "Bekijk + triageer in de inbox (/admin/business/inbox).",
    ],
    eventKey: "client_submission_received",
  });
  await confirmLeadToSender({ lead, email, fullName });

  return { ok: true, submissionId: row.id };
}
