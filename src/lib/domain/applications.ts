/**
 * Stage-1 chef application (PR-FB-5). The native replacement for the Jotform
 * "work with us" apply form. Writes a chef_submissions row (source 'native_apply')
 * — NOT a chef. The office triages it in the inbox and, after a chat, converts
 * it to a chef + sends the full Stage-2 onboarding form.
 *
 * The apply form is fully admin-editable (custom fields). We read the well-known
 * field keys (full_name/email/phone/city/applying_as/employment_type/message)
 * into structured submission columns; everything submitted is also kept in
 * raw_payload so admin-added questions are never lost.
 */

import { db } from "@/lib/db/client";
import { chefSubmissions } from "@/lib/db/schema";
import { keptApart, tellPrivacyAboutReturn } from "@/lib/domain/erased-resubmission";
import { flattenFields, getPublishedForm } from "@/lib/domain/forms";
import { confirmLeadToSender, mailOfficeAboutLead, type Lead } from "@/lib/domain/lead-mail";
import type { FormSubmitValue } from "@/lib/forms/types";
import { validateForm } from "@/lib/forms/validation";
import { recipientsForForm } from "@/lib/notifications";
import { cleanOrigin } from "@/lib/origin";

export const APPLY_FORM_SLUG = "chef-apply";

const MAX_FIELD_LEN = 2000;

function str(v: FormSubmitValue): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s.slice(0, MAX_FIELD_LEN) : null;
}

export async function submitApplication(args: {
  values: Record<string, FormSubmitValue>;
  /** Where the visitor came from, as the browser sent it. */
  origin?: unknown;
}): Promise<
  | { ok: true; submissionId: string }
  | { ok: false; error: string; fieldErrors?: Record<string, string> }
> {
  const form = await getPublishedForm(APPLY_FORM_SLUG);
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

  const applyingRaw = str(args.values.applying_as);
  const employmentRaw = str(args.values.employment_type);
  const applyingAs = applyingRaw === "chef" || applyingRaw === "front_of_house" ? applyingRaw : null;
  const employmentType =
    employmentRaw === "payroll" || employmentRaw === "zzp" || employmentRaw === "both" ? employmentRaw : null;

  const email = str(args.values.email)?.toLowerCase() ?? null;
  const origin = cleanOrigin(args.origin);

  // Erased on request before (AVG art. 17): it waits apart in the inbox, and only whoever handles privacy hears it.
  const apart = await keptApart(email);

  const [row] = await db
    .insert(chefSubmissions)
    .values({
      externalId: `native_${crypto.randomUUID()}`,
      source: "native_apply",
      rawPayload: sanitized,
      fullName: str(args.values.full_name),
      email,
      phone: str(args.values.phone),
      locationPreference: str(args.values.city),
      notes: str(args.values.message),
      applyingAs,
      employmentType,
      origin,
      status: "new",
      ...apart,
    })
    .returning({ id: chefSubmissions.id });
  if (apart) {
    await tellPrivacyAboutReturn({ kind: "chef", submissionId: row.id, source: "/sollicitatie" });
    return { ok: true, submissionId: row.id };
  }

  const fullName = str(args.values.full_name);
  const name = fullName ?? "onbekend";
  const lead: Lead = { kind: "chef", submissionId: row.id, name, source: "/sollicitatie" };
  await mailOfficeAboutLead({
    lead,
    recipients: () => recipientsForForm(APPLY_FORM_SLUG, "chef_submission_received"),
    subject: `🍳 Nieuwe chef-aanmelding: ${name}`,
    lines: [
      "Nieuwe aanmelding via /sollicitatie.",
      `Naam: ${name}`,
      `E-mail: ${str(args.values.email) ?? "—"}`,
      `Telefoon: ${str(args.values.phone) ?? "—"}`,
      `Werkt als: ${applyingAs ?? "—"} · ${employmentType ?? "—"}`,
      "Bekijk + triageer in de inbox (/admin/business/inbox).",
    ],
    eventKey: "chef_submission_received",
  });
  await confirmLeadToSender({ lead, email, fullName });

  return { ok: true, submissionId: row.id };
}
