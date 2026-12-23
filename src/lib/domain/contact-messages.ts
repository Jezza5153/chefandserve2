/**
 * Native /contact-us message submission (PR-K2-2). Replaces the old `mailto:`
 * form so the message stays inside our system. Lands a client_submissions row
 * (source 'native_contact') — it shows in /admin/business/inbox alongside
 * staffing requests — and mails the office; if that mail fails the owners are told.
 *
 * Fixed-shape (NOT the form builder): it's a general "stuur een bericht", not a
 * structured intake. Mirrors the validation/insert/notify shape of
 * src/lib/domain/client-requests.ts.
 */

import { db } from "@/lib/db/client";
import { clientSubmissions } from "@/lib/db/schema";
import { keptApart, tellPrivacyAboutReturn } from "@/lib/domain/erased-resubmission";
import { mailOfficeAboutLead, type Lead } from "@/lib/domain/lead-mail";
import { requestRoleLabel } from "@/lib/domain/request-role";
import { isUrgent } from "@/lib/domain/urgent-words";
import { isValidEmail } from "@/lib/forms/validation";
import { recipientsForForm } from "@/lib/notifications";
import { cleanOrigin } from "@/lib/origin";

const MAX = 2000;
function s(v: string | null | undefined): string | null {
  const t = (v ?? "").trim();
  return t ? t.slice(0, MAX) : null;
}

export type ContactInput = {
  name?: string;
  company?: string;
  email?: string;
  phone?: string;
  role?: string;
  message?: string;
};

export async function submitContactMessage(
  input: ContactInput,
  /** Where the visitor came from, as the browser sent it. */
  origin?: unknown,
): Promise<
  | { ok: true; submissionId: string }
  | { ok: false; error: string; fieldErrors?: Record<string, string> }
> {
  const name = s(input.name);
  const email = s(input.email)?.toLowerCase() ?? null;
  const message = s(input.message);

  const fieldErrors: Record<string, string> = {};
  if (!name) fieldErrors.name = "Vul je naam in.";
  if (!email || !isValidEmail(email)) fieldErrors.email = "Vul een geldig e-mailadres in.";
  if (!message) fieldErrors.message = "Vul een bericht in.";
  if (Object.keys(fieldErrors).length > 0) return { ok: false, error: "validation", fieldErrors };

  const company = s(input.company);
  const role = s(input.role);
  const phone = s(input.phone);
  const apart = await keptApart(email);

  const [row] = await db
    .insert(clientSubmissions)
    .values({
      externalId: `native_${crypto.randomUUID()}`,
      source: "native_contact",
      rawPayload: { name, company, email, phone, role, message },
      companyName: company,
      contactName: name,
      email,
      phone,
      roleRequested: role,
      notes: message,
      origin: cleanOrigin(origin),
      status: "new",
      ...apart,
    })
    .returning({ id: clientSubmissions.id });

  // The sender sees the same page as everybody: it does not tell who was erased.
  if (apart) {
    await tellPrivacyAboutReturn({ kind: "client", submissionId: row.id, source: "/contact-us" });
    return { ok: true, submissionId: row.id };
  }

  const lead: Lead = {
    kind: "client",
    submissionId: row.id,
    name: company ?? name!,
    source: "/contact-us",
  };
  await mailOfficeAboutLead({
    lead,
    recipients: () => recipientsForForm("contact", "client_submission_received"),
    subject: `${isUrgent("", message!) ? "SPOED: " : ""}✉️ Nieuw bericht via contact: ${name}`,
    lines: [
      "Nieuw bericht via /contact-us.",
      `Naam: ${name}`,
      `Bedrijf: ${company ?? "—"}`,
      `E-mail: ${email}`,
      `Telefoon: ${phone ?? "—"}`,
      `Rol: ${requestRoleLabel(role)}`,
      `Bericht: ${message}`,
      "Bekijk in de inbox (/admin/business/inbox).",
    ],
    eventKey: "client_submission_received",
  });

  return { ok: true, submissionId: row.id };
}
