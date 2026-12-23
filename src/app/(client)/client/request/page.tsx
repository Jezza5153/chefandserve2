/**
 * /client/request — klant submits a shift request from inside the portal.
 *
 * PR-F3. Replaces the stub. Drops into the same client_submissions table
 * the Jotform webhooks use, so it shows up in the admin inbox alongside
 * external submissions with a "from portal" badge.
 *
 * Security:
 *   - requireClientSelf() resolves the client record via session.user.id
 *     → clients.userId. The user CANNOT supply a clientId in the form;
 *     the lookup is the auth.
 *   - Pre-fills the form with the authed client's known data (name,
 *     email, location) so they don't have to re-type.
 *   - Drops in with status='triaged' (skip "new" — this is a known client)
 *     so admin sees it with priority styling.
 *
 * Whoever the route 'client_portal_request' names gets a mail and a message in the app. When the
 * mail reaches nobody, the owners hear that too.
 */

import { eq } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";

import { CallOffice } from "@/components/CallOffice";
import { fieldClass } from "@/components/forms/Fields";
import { db } from "@/lib/db/client";
import { recordAuditFromRequest } from "@/lib/audit";
import { clients, clientSubmissions } from "@/lib/db/schema";
import { mailOfficeAboutLead } from "@/lib/domain/lead-mail";
import { requestRoleLabel } from "@/lib/domain/request-role";
import { amsterdamDayKey, formatDutchDay, parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { recipientsFor, tellOffice } from "@/lib/notifications";
import { requireAuth } from "@/lib/permissions";
import { expandOccurrences } from "@/lib/recurrence";

export const metadata = { title: "Nieuwe aanvraag" };
export const dynamic = "force-dynamic";

async function requireClientSelf(): Promise<{
  clientId: string;
  companyName: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  city: string | null;
  segment: string | null;
}> {
  const session = await requireAuth("/client/request");
  const [c] = await db
    .select({
      id: clients.id,
      companyName: clients.companyName,
      contactName: clients.contactName,
      email: clients.email,
      phone: clients.phone,
      city: clients.city,
      segment: clients.segment,
    })
    .from(clients)
    .where(eq(clients.userId, session.user.id))
    .limit(1);
  if (!c) redirect("/client");
  return {
    clientId: c.id,
    companyName: c.companyName,
    contactName: c.contactName,
    email: c.email,
    phone: c.phone,
    city: c.city,
    segment: c.segment,
  };
}

const ROLE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "keukenhulp", label: "Keukenhulp" },
  { value: "commis", label: "Commis chef" },
  { value: "chef_de_partie", label: "Chef de partie" },
  { value: "sous_chef", label: "Sous-chef" },
  { value: "chef_de_cuisine", label: "Chef de cuisine" },
  { value: "executive_chef", label: "Executive chef" },
  { value: "patissier", label: "Patissier" },
  { value: "banqueting", label: "Banqueting" },
  { value: "breakfast", label: "Breakfast" },
  { value: "roomservice", label: "Roomservice" },
  { value: "bediening", label: "Bediening" },
  { value: "host", label: "Host(ess)" },
  { value: "runner", label: "Runner" },
  { value: "other", label: "Anders (specificeer in opmerking)" },
];

const SEGMENT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "casual", label: "Casual / brasserie" },
  { value: "fine_dining", label: "Fine dining" },
  { value: "hotel", label: "Hotel" },
  { value: "banqueting", label: "Banqueting" },
  { value: "catering", label: "Catering" },
  { value: "event", label: "Event" },
  { value: "corporate", label: "Corporate" },
];

const inputCls = `${fieldClass} min-h-11`;

/** A date from the form in words. The browser sends a real one; anything else stays as it came. */
function dayInWords(day: string): string {
  const at = parseDutchDateTime(day, "12:00");
  return at ? formatDutchDay(at, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : day;
}

async function submitPortalRequest(formData: FormData) {
  "use server";
  const me = await requireClientSelf();

  const roleNeeded = String(formData.get("roleNeeded") ?? "").trim();
  const segment = String(formData.get("segment") ?? "").trim();
  const startDate = String(formData.get("startDate") ?? "").trim();
  const endDate = String(formData.get("endDate") ?? "").trim();
  const headcountStr = String(formData.get("headcount") ?? "1").trim();
  const notes = String(formData.get("notes") ?? "").trim();
  const rateHint = String(formData.get("rateHint") ?? "").trim();
  const repeat = String(formData.get("repeat") ?? "") === "on";
  const repeatFreq =
    String(formData.get("repeatFreq") ?? "weekly") === "biweekly" ? "biweekly" : "weekly";
  const repeatUntil = String(formData.get("repeatUntil") ?? "").trim();

  // Light server-side validation. Client-side `required` handles most.
  if (!roleNeeded) redirect("/client/request?error=missing-role");
  if (!startDate) redirect("/client/request?error=missing-start");
  if (endDate && endDate < startDate) {
    redirect("/client/request?error=bad-dates");
  }
  if (repeat && !repeatUntil) redirect("/client/request?error=missing-repeat-until");
  if (repeat && repeatUntil < startDate) redirect("/client/request?error=bad-repeat");
  const headcount = Math.max(1, Math.min(99, Number(headcountStr) || 1));

  // Recurring → one submission per occurrence (single-day, same weekday), capped.
  const occurrences =
    repeat && repeatUntil ? expandOccurrences(startDate, repeatFreq, repeatUntil) : [startDate];
  const recurring = repeat && occurrences.length > 1;

  const stamp = Date.now();
  const rows = occurrences.map((occ, i) => {
    const dateNeededDisplay = recurring
      ? occ
      : endDate && endDate !== startDate
        ? `${startDate} t/m ${endDate}`
        : startDate;
    return {
      externalId: `portal-${me.clientId}-${stamp}-${i}`,
      source: "client_portal",
      // PR-AUDIT-1: authoritative owner FK (scopes retract + klant reads).
      clientId: me.clientId,
      rawPayload: {
        via: "client_portal",
        submittedByClientId: me.clientId,
        roleNeeded,
        segment,
        startDate: recurring ? occ : startDate,
        endDate: recurring ? null : endDate,
        headcount,
        notes,
        rateHint,
        ...(recurring
          ? {
              recurrence: {
                freq: repeatFreq,
                until: repeatUntil,
                index: i + 1,
                total: occurrences.length,
              },
            }
          : {}),
      },
      companyName: me.companyName,
      contactName: me.contactName,
      email: me.email,
      phone: me.phone,
      roleRequested: roleNeeded,
      segment: segment || me.segment,
      dateNeeded: dateNeededDisplay,
      headcount,
      location: me.city,
      notes,
      // Known-client request — skip "new" triage step
      status: "triaged" as const,
    };
  });

  const inserted = await db
    .insert(clientSubmissions)
    .values(rows)
    .returning({ id: clientSubmissions.id });
  const row = inserted[0]!;

  await recordAuditFromRequest({
    action: "client.portal_request_submitted",
    resource: "client_submissions",
    resourceId: row.id,
    after: {
      clientId: me.clientId,
      roleNeeded,
      segment,
      headcount,
      startDate,
      endDate,
      recurring,
      occurrences: rows.length,
    },
  });

  const role = requestRoleLabel(roleNeeded);
  const firstDay = dayInWords(startDate);
  await tellOffice("client_portal_request", {
    type: "client_portal_request",
    title: `${me.companyName} vraagt personeel aan`,
    body: `${headcount} × ${role}, ${
      recurring
        ? `${rows.length} keer vanaf ${firstDay}`
        : endDate && endDate !== startDate
          ? `${firstDay} t/m ${dayInWords(endDate)}`
          : firstDay
    }`,
    // Every day that repeats is a request of its own: the list shows them all.
    actionUrl: `/admin/business/inbox${recurring ? "" : `/client/${row.id}`}`,
    entityType: "client_submission",
    entityId: row.id,
  }).catch((e) => console.error("[portal-request] office bell failed:", e));

  const whenDisplay = recurring
    ? `${occurrences.length}× ${repeatFreq === "biweekly" ? "om de week" : "wekelijks"} vanaf ${startDate} t/m ${repeatUntil}`
    : endDate && endDate !== startDate
      ? `${startDate} t/m ${endDate}`
      : startDate;

  await mailOfficeAboutLead({
    lead: { kind: "client", submissionId: row.id, name: me.companyName, source: "/client/request" },
    recipients: () => recipientsFor("client_portal_request"),
    subject: recurring
      ? `🏨 Portaal-aanvraag (${rows.length}×): ${me.companyName} — ${role}`
      : `🏨 Portaal-aanvraag: ${me.companyName} — ${role}`,
    lines: [
      `Klant: ${me.companyName}`,
      `Contactpersoon: ${me.contactName ?? "—"}`,
      `Rol: ${role}`,
      `Segment: ${segment || me.segment || "—"}`,
      `Wanneer: ${whenDisplay}`,
      `Aantal: ${headcount}`,
      `Tarief-hint: ${rateHint || "—"}`,
      `Locatie: ${me.city ?? "—"}`,
      `Opmerking: ${notes || "—"}`,
      `Bekijk: ${env.NEXT_PUBLIC_APP_URL}/admin/business/inbox`,
    ],
    eventKey: "client_portal_request",
  });

  redirect(`/client/request?ok=${rows.length}`);
}

export default async function ClientRequestPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const me = await requireClientSelf();
  const params = await searchParams;

  const todayIso = amsterdamDayKey(new Date());

  const errorMsg =
    params.error === "missing-role"
      ? "Selecteer welke rol je nodig hebt."
      : params.error === "missing-start"
        ? "Vul een startdatum in."
        : params.error === "bad-dates"
          ? "Einddatum kan niet vóór de startdatum liggen."
          : params.error === "missing-repeat-until"
            ? "Kies tot wanneer de aanvraag wekelijks herhaald moet worden."
            : params.error === "bad-repeat"
              ? "De herhaaldatum kan niet vóór de startdatum liggen."
              : null;

  const okCount = params.ok ? Math.max(0, Number(params.ok) || 0) : 0;
  if (okCount >= 1) {
    return (
      <div className="max-w-2xl">
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-8 md:p-10">
          <div className="flex items-start gap-4">
            <span
              aria-hidden
              className="flex size-10 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-2xl font-bold leading-none text-white"
            >
              ✓
            </span>
            <div className="min-w-0 break-words">
              <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-emerald-800">
                Aanvraag ontvangen
              </p>
              <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">
                Bedankt — we hebben je {okCount > 1 ? `${okCount} aanvragen` : "aanvraag"} binnen
              </h1>
              <p className="mt-4 max-w-prose text-sm leading-relaxed text-ink-700">
                Maarten of Gina kijkt er binnen <strong>4 werkuren</strong>
                {" "}naar en stuurt je voorstellen via e-mail naar{" "}
                <strong>{me.email ?? "je opgegeven e-mailadres"}</strong>.
                Spoed? <CallOffice />
              </p>
              <p className="mt-3 text-xs text-ink-500">
                Je vindt deze aanvraag terug onder &ldquo;Mijn shifts&rdquo;
                zodra er een voorstel is.
              </p>
            </div>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap gap-3">
          <Link
            href="/client/request"
            className="inline-block rounded-full bg-burgundy px-5 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-white hover:bg-burgundy-900"
          >
            Nog een aanvraag indienen
          </Link>
          <Link
            href="/client/shifts"
            className="inline-block rounded-full border border-burgundy/30 px-5 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-burgundy hover:bg-burgundy/5"
          >
            Mijn shifts bekijken
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div>
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Nieuwe aanvraag
      </p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">
        Vraag personeel aan
      </h1>
      <p className="mt-4 max-w-prose text-sm leading-relaxed text-ink-700">
        Vertel ons wat je nodig hebt. Wij matchen handmatig binnen 4-24 uur en
        sturen voorstellen naar <strong>{me.email ?? "het opgegeven e-mailadres"}</strong>.
        Sneller? <CallOffice />
      </p>

      <form action={submitPortalRequest} className="mt-8 space-y-6">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <label>
            <span className="mb-1 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
              Welke rol *
            </span>
            <select
              name="roleNeeded"
              required
              defaultValue=""
              className={inputCls}
            >
              <option value="" disabled>
                Kies een rol…
              </option>
              {ROLE_OPTIONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>

          <label>
            <span className="mb-1 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
              Segment / sfeer
            </span>
            <select
              name="segment"
              defaultValue={me.segment ?? ""}
              className={inputCls}
            >
              <option value="">— (zelfde als jouw profiel)</option>
              {SEGMENT_OPTIONS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <label>
            <span className="mb-1 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
              Startdatum *
            </span>
            <input
              type="date"
              name="startDate"
              required
              min={todayIso}
              className={inputCls}
            />
          </label>

          <label>
            <span className="mb-1 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
              Einddatum
            </span>
            <input
              type="date"
              name="endDate"
              min={todayIso}
              className={inputCls}
            />
          </label>

          <label>
            <span className="mb-1 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
              Aantal personen
            </span>
            <input
              type="number"
              name="headcount"
              min={1}
              max={99}
              defaultValue={1}
              className={inputCls}
            />
          </label>
        </div>

        {/* Recurrence — vaste shift (B4) */}
        <fieldset className="min-w-0 rounded-lg border border-ink-200 p-4">
          <label className="flex items-center gap-2.5">
            <input type="checkbox" name="repeat" className="h-4 w-4 accent-burgundy" />
            <span className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
              Wekelijks herhalen
            </span>
          </label>
          <p className="mt-1.5 text-xs text-ink-500">
            Voor een vaste shift — we maken één aanvraag per keer (max 12). Vul de frequentie
            en tot wanneer; alleen actief als je hierboven aanvinkt.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
            <label>
              <span className="mb-1 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
                Frequentie
              </span>
              <select name="repeatFreq" defaultValue="weekly" className={inputCls}>
                <option value="weekly">Elke week</option>
                <option value="biweekly">Om de week</option>
              </select>
            </label>
            <label>
              <span className="mb-1 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
                Herhaal tot
              </span>
              <input type="date" name="repeatUntil" min={todayIso} className={inputCls} />
            </label>
          </div>
        </fieldset>

        <label className="block">
          <span className="mb-1 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            Tarief-indicatie (optioneel)
          </span>
          <input
            type="text"
            name="rateHint"
            placeholder="bijv. €35-40 per uur"
            className={`${inputCls} placeholder-ink-500`}
          />
        </label>

        <label className="block">
          <span className="mb-1 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            Opmerking — waar gaat het om?
          </span>
          <textarea
            name="notes"
            rows={4}
            placeholder="Wat voor avond, brigade-grootte, allergieën, voorkeur voor specifieke chef…"
            className={`${inputCls} placeholder-ink-500`}
          />
        </label>

        {errorMsg ? (
          <p className="rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
            {errorMsg}
          </p>
        ) : null}

        <button
          type="submit"
          className="rounded-full bg-burgundy px-6 py-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white transition-colors hover:bg-burgundy-900"
        >
          Aanvraag indienen
        </button>
      </form>

      <p className="mt-10 text-xs leading-relaxed text-ink-500">
        Door dit formulier in te dienen verzend je een aanvraag — er wordt
        geen contract automatisch gesloten. Maarten of Gina neemt contact
        op met een voorstel.
      </p>
    </div>
  );
}
