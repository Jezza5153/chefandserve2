/**
 * /admin/business/hours/[id] — admin detail page for one shift_hours row.
 *
 * PR-CHEF-1. Minimal end-to-end: shows trust timeline + margin + approve/
 * reject buttons. The bulk-approve queue + dispute UX is PR-CHEF-3.
 *
 * The server actions only check the right and pick the message. The work is in
 * `domain/hours.ts` and `domain/hours-admin.ts`, shared with the queue and the assistant.
 * Approved hours are corrected through `domain/hours-corrections.ts`.
 */

import { eq, inArray } from "drizzle-orm";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { HumanStatusBadge } from "@/components/hours/HumanStatusBadge";
import { TrustTimeline } from "@/components/hours/TrustTimeline";
import { readTypedTime } from "../../typed-time";
import { AdminRejectForm } from "./AdminRejectForm";
import { ApprovedHoursForm, HoursCorrectForm, HoursFinalizeForm, HoursVoidForm, type CorrectionAnswer } from "./HoursOpsForms";
import { db } from "@/lib/db/client";
import { approveHoursRow, rejectHoursRow } from "@/lib/domain/hours";
import {
  adminEditHours,
  findHoursClaim,
  voidHours as voidHoursRow,
  type SignedChoice,
} from "@/lib/domain/hours-admin";
import {
  correctApprovedHours,
  creditedCents,
  currentHours,
  listCorrections,
  previewCorrection,
  type CurrentHours,
} from "@/lib/domain/hours-corrections";
import {
  chefGetsIt,
  claimText,
  CORRECTION_REFUSED,
  creditedText,
  paidSoFarFields,
  type PaidSoFar,
  previewText,
  stillOpenForChef,
  whoHearsOf,
} from "@/lib/domain/hours-in-words";
import { berekenToeslagenVoorUren, getToeslagenVoorUren } from "@/lib/domain/surcharges";
import {
  chefInvoiceItems,
  chefs,
  clients,
  shiftHours,
  shifts,
} from "@/lib/db/schema";
import {
  dutchInputValue,
  formatDutchDateTime,
  formatDutchDay,
  formatDutchTime,
  parseDutchDateTime,
} from "@/lib/dutch-time";
import {
  approvalRefusedText,
  formatEuro,
  formatWorkedMinutes,
  humanNextAction,
  humanStatus,
  timelineDots,
} from "@/lib/hours-labels";
import { isDraftNumber } from "@/lib/invoice-labels";
import { formatShiftRole } from "@/lib/labels";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { typedFields } from "@/lib/typed-fields";

export const metadata = { title: "Uren keuren", robots: { index: false } };
export const dynamic = "force-dynamic";

/* -------- helpers ------------------------------------------------------ */

async function loadFull(id: string) {
  const [row] = await db
    .select({
      h: shiftHours,
      chefName: chefs.fullName,
      ...paidSoFarFields,
      clientName: clients.companyName,
      shiftStart: shifts.startsAt,
      shiftEnd: shifts.endsAt,
      shiftRole: shifts.roleNeeded,
      shiftLocation: shifts.location,
    })
    .from(shiftHours)
    .innerJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(eq(shiftHours.id, id))
    .limit(1);
  return row;
}

const NOT_SETTLED = {
  payroll: "nog niet in een payroll-batch.",
  "next-invoice": "nog niet verrekend, de chef stuurt zelf een factuur.",
  "own-invoice": "de chef stuurt zelf een factuur.",
  "with-hours": "nog niet in een payroll-batch.",
};

/** Which of these corrections stand on an invoice of the chef that is approved. */
async function approvedOnChefInvoice(correctionIds: string[]): Promise<Set<string | null>> {
  const rows = await db
    .select({ id: chefInvoiceItems.correctionId })
    .from(chefInvoiceItems)
    .where(inArray(chefInvoiceItems.correctionId, correctionIds));
  return new Set(rows.map((row) => row.id));
}

/* -------- server actions ----------------------------------------------- */

async function approve(formData: FormData) {
  "use server";
  const session = await requirePermission("hours", "approve");
  const id = String(formData.get("hoursId") ?? "");
  if (!id) return;

  const result = await approveHoursRow({
    hoursId: id,
    approverUserId: session.user.id,
  }).catch((e: unknown) => {
    console.error("approveHoursRow failed", id, e);
    return { ok: false as const, reason: "failed" as const };
  });
  if (!result.ok) redirect(`/admin/business/hours/${id}?error=${result.reason}`);

  redirect("/admin/business/hours?ok=approved");
}

async function reject(formData: FormData) {
  "use server";
  const session = await requirePermission("hours", "approve");
  const id = String(formData.get("hoursId") ?? "");
  if (!id) return;

  const result = await rejectHoursRow({
    hoursId: id,
    rejecterUserId: session.user.id,
    adminNotes: String(formData.get("adminNotes") ?? ""),
  });
  if (!result.ok) {
    const error = result.reason === "reason-too-short" ? "reason-required" : "stale";
    redirect(`/admin/business/hours/${id}?error=${error}`);
  }

  redirect("/admin/business/hours?ok=rejected");
}

/* -------- hours-ops actions (correct / finalize / void) ---------------- */

// Change the actual numbers on a row that is not approved yet (admin). Recomputes
// worked-minutes in the domain layer. Signed hours go back to the client, or not: `signed`.
async function editHours(_previous: string | null, formData: FormData): Promise<string> {
  "use server";
  const session = await requirePermission("hours", "approve");
  const id = String(formData.get("hoursId") ?? "");
  const row = id ? await loadFull(id) : undefined;
  if (!row) return approvalRefusedText("stale");

  const started = readTypedTime("Begin", String(formData.get("startedAt") ?? ""), row.h.startedAt);
  if (!started.at) return started.error;
  const ended = readTypedTime("Einde", String(formData.get("endedAt") ?? ""), row.h.endedAt);
  if (!ended.at) return ended.error;

  const typed = typedFields(formData);
  const reason = typed.required("reason", "Reden");
  const breakMinutes = typed.whole("breakMinutes", "Pauze (minuten)", 0, 24 * 60) ?? 0;
  const chefRateCents = typed.rate("chefRateEur", "Cheftarief per uur") ?? undefined;
  const clientRateCents = typed.rate("clientRateEur", "Klanttarief per uur") ?? undefined;
  const signed: SignedChoice =
    typed.text("signed") === "agreed"
      ? { kind: "client-agreed", who: typed.required("agreedBy", "Wie is akkoord"), when: typed.required("agreedOn", "Op welke dag") }
      : { kind: "sign-again" };
  if (signed.kind === "client-agreed" && signed.when) {
    const agreedAt = parseDutchDateTime(signed.when, "00:00");
    if (!agreedAt || agreedAt > new Date()) typed.refuse("Op welke dag", "kies vandaag of een dag die geweest is.");
  }
  const problem = typed.problem();
  if (problem) return problem;

  const adminNotesRaw = String(formData.get("adminNotes") ?? "").trim();
  const adminNotes = adminNotesRaw.length > 0 ? adminNotesRaw : null;

  const result = await adminEditHours({
    hoursId: id,
    actorUserId: session.user.id,
    startedAt: started.at,
    endedAt: ended.at,
    breakMinutes,
    chefRateCents,
    clientRateCents,
    adminNotes,
    reason,
    signed,
  });

  if (!result.ok) {
    return result.reason === "stale-or-locked" ? approvalRefusedText("stale") : CORRECTION_REFUSED[result.reason];
  }

  redirect(`/admin/business/hours/${id}?ok=${result.signAgain ? "sign-again" : "edited"}`);
}

// Approved hours: "Reken uit" shows what a change does, "Leg vast" records it as a correction.
async function correctHours(_previous: CorrectionAnswer, formData: FormData): Promise<CorrectionAnswer> {
  "use server";
  const session = await requirePermission("hours", "approve");
  const refuse = (error: string, preview: NonNullable<CorrectionAnswer>["preview"] = null) => ({ error, preview });
  const typed = typedFields(formData);
  const id = typed.text("hoursId");
  const row = id ? await loadFull(id) : undefined;
  const now = row ? await currentHours(id) : null;
  if (!row || !now) return refuse(CORRECTION_REFUSED["not-approved"]);
  const basedOn = typed.text("basedOn") || null;
  if (now.lastCorrectionId !== basedOn) {
    return refuse("Iemand anders heeft deze uren intussen gecorrigeerd. Ververs de pagina en begin met de nieuwe stand.");
  }

  const started = readTypedTime("Begin", typed.text("startedAt"), now.startedAt);
  if (!started.at) return refuse(started.error);
  const ended = readTypedTime("Einde", typed.text("endedAt"), now.endedAt);
  if (!ended.at) return refuse(ended.error);
  const change = {
    hoursId: id,
    startedAt: started.at,
    endedAt: ended.at,
    breakMinutes: typed.whole("breakMinutes", "Pauze (minuten)", 0, 24 * 60) ?? 0,
    chefRateCents: typed.rate("chefRateEur", "Cheftarief per uur") ?? 0,
    clientRateCents: typed.rate("clientRateEur", "Klanttarief per uur") ?? 0,
    notWorked: formData.has("notWorked"),
  };
  const problem = typed.problem();
  if (problem) return refuse(problem);

  const worked = await previewCorrection(change);
  if (!worked.ok) return refuse(CORRECTION_REFUSED[worked.reason]);
  const shown = previewText(worked.preview, row, await stillOpenForChef(row.h));
  if (typed.text("step") !== "save") return { error: null, preview: shown };

  const result = await correctApprovedHours({
    ...change,
    basedOn,
    reason: typed.text("reason"),
    seen: { chefDeltaCents: Number(typed.text("seenChef")), clientDeltaCents: Number(typed.text("seenClient")) },
    actorUserId: session.user.id,
  });
  if (!result.ok) return refuse(CORRECTION_REFUSED[result.reason], shown);
  redirect(`/admin/business/hours/${id}?ok=corrected`);
}

// Approve hours that the client did not sign. The office says why.
async function finalizeHours(_previous: string | null, formData: FormData): Promise<string> {
  "use server";
  const session = await requirePermission("hours", "approve");
  const id = String(formData.get("hoursId") ?? "");

  const result = await approveHoursRow({
    hoursId: id,
    approverUserId: session.user.id,
    unsignedReason: String(formData.get("reason") ?? ""),
  }).catch((e: unknown) => {
    console.error("approveHoursRow failed", id, e);
    redirect(`/admin/business/hours/${id}?error=failed`);
  });
  if (!result.ok) return approvalRefusedText(result.reason);
  redirect("/admin/business/hours?ok=approved");
}

// Void a row (no-show / cancelled after completion). Blocked for exported, billed or paid.
async function voidHours(_previous: string | null, formData: FormData): Promise<string> {
  "use server";
  const session = await requirePermission("hours", "approve");
  const id = String(formData.get("hoursId") ?? "");

  const result = await voidHoursRow({
    hoursId: id,
    actorUserId: session.user.id,
    reason: String(formData.get("reason") ?? ""),
  });
  if (result.ok) redirect("/admin/business/hours?ok=voided");

  if (result.reason === "reason-too-short") return "Geef een reden van minimaal 3 tekens waarom de uren vervallen.";
  const claim = await findHoursClaim(id);
  const row = await loadFull(id);
  return claim && row ? `De uren zijn niet vervallen. ${claimText(claim, row)}` : approvalRefusedText("stale");
}

/* -------- page --------------------------------------------------------- */

const SAVED: Record<string, string> = {
  edited: "Uren bijgewerkt.",
  "sign-again": "Uren bijgewerkt. De klant moet opnieuw tekenen en krijgt daar bericht van.",
  approved: "Uren goedgekeurd.",
  voided: "Uren gemarkeerd als vervallen.",
};

export default async function AdminHoursDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  const session = await requirePermission("hours", "approve");
  const { id } = await params;
  const sp = await searchParams;
  const ctx = await loadFull(id);
  if (!ctx) notFound();

  const now = (await currentHours(id))!;
  const corrections = await listCorrections(id);
  const onChefInvoice = await approvedOnChefInvoice(corrections.map((c) => c.id));
  const status = ctx.h.status;
  // Existing approve/reject path — ONLY from client_signed (unchanged).
  const canApprove = status === "client_signed";
  // Hours-ops gating:
  const isLocked = status === "exported" || status === "void";
  // Change in place: until the approval. After that the row is read-only and a
  // change is a correction next to it.
  const canEdit = !isLocked && status !== "admin_approved";
  const canCorrect = status === "admin_approved" || status === "exported";
  // Void: any status except exported/void (an approved row can still be voided
  // e.g. a no-show discovered after approval), unless it is already billed or paid.
  const canVoid = !isLocked;
  const claim = canVoid ? await findHoursClaim(id) : null;
  // Manual finalize/override: rows that never went through client-sign and
  // aren't already final. (client_signed uses the existing Approve button.)
  const canFinalize =
    status === "draft" ||
    status === "submitted" ||
    status === "client_rejected" ||
    status === "admin_rejected";
  // Any action controls at all → show the action section; else "Geen actie".
  const hasActions = canApprove || canEdit || canCorrect || canVoid || canFinalize;

  const errorMsg =
    sp.error === "reason-required"
      ? "Geef een reden (minimaal 5 tekens) waarom je terugzet."
      : sp.error === "no_rate" || sp.error === "stale"
        ? approvalRefusedText(sp.error)
        : sp.error === "failed"
          ? canCorrect
            ? "De uren zijn goedgekeurd, maar daarna ging er iets mis. Misschien heeft niet iedereen een mail gekregen."
            : "Goedkeuren is niet gelukt: de toeslag of de regel in het logboek kon niet worden opgeslagen. Er is niets goedgekeurd en er is geen mail verstuurd. Probeer het nog een keer. Blijft dit gebeuren, meld het dan bij de beheerder."
          : null;
  const whoHears = canCorrect ? await whoHearsOf(id, ctx.creditedForGood) : "";
  const okMsg = sp.ok === "corrected" ? `Correctie vastgelegd. ${whoHears}` : SAVED[sp.ok ?? ""];

  // Prefill values for the forms (Dutch wall-clock).
  const figures = {
    startedAtLocal: dutchInputValue(now.startedAt),
    endedAtLocal: dutchInputValue(now.endedAt),
    breakMinutes: now.breakMinutes,
    chefRateCents: now.chefRateCents,
    clientRateCents: now.clientRateCents,
  };
  const surcharge = await surchargeText(now, canEdit);
  const credited = await creditedNotes(now, ctx);
  const mayOpenInvoice = claim?.kind === "invoice" && (await hasPermission(session, "invoices", "read"));

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-4">
        <Link
          href="/admin/business/hours"
          className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
        >
          ← Uren keuren
        </Link>
      </div>

      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Uren keuren
      </p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">
        {ctx.chefName} · {ctx.clientName}
      </h1>
      <p className="mt-2 text-sm text-ink-500">
        {formatDutchDay(ctx.shiftStart, { weekday: "long", day: "numeric", month: "long" })} · {formatShiftRole(ctx.shiftRole)}
        {ctx.shiftLocation ? ` · ${ctx.shiftLocation}` : null}
      </p>

      <div className="mt-4 flex items-center gap-2">
        <HumanStatusBadge status={ctx.h.status} />
        <span className="text-sm text-ink-700">{humanNextAction(ctx.h.status, "admin")}</span>
      </div>

      {/* Receipt */}
      <div className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
        <h2 className="font-serif text-lg text-ink-900">Ingevulde uren</h2>
        <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
          <Row label="Gepland" value={`${formatDutchTime(ctx.shiftStart)} – ${formatDutchTime(ctx.shiftEnd)}`} />
          <Row label="Ingevuld" value={`${formatDutchTime(ctx.h.startedAt)} – ${formatDutchTime(ctx.h.endedAt)}`} />
          <Row label="Pauze" value={`${ctx.h.breakMinutes} min`} />
          <Row label="Totaal" value={formatWorkedMinutes(ctx.h.workedMinutes)} />
        </dl>
        {ctx.h.unsignedReason ? (
          <p className="mt-3 text-sm text-ink-700">Goedgekeurd zonder handtekening van de klant. Reden: {ctx.h.unsignedReason}</p>
        ) : null}
        {ctx.h.chefNotes ? (
          <p className="mt-3 rounded border border-ink-200 bg-bg-gray px-3 py-2 text-xs italic text-ink-700">
            Chef-notitie: {ctx.h.chefNotes}
          </p>
        ) : null}
        {ctx.h.clientNotes ? (
          <p className="mt-3 rounded border border-ink-200 bg-bg-gray px-3 py-2 text-xs italic text-ink-700">
            Klant-notitie: {ctx.h.clientNotes}
          </p>
        ) : null}
      </div>

      {/* Money */}
      <div className="mt-6 rounded-lg border border-ink-200 bg-white p-6">
        <h2 className="font-serif text-lg text-ink-900">Bedragen</h2>
        <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-3">
          <Row label="Chef kost" value={formatEuro(now.chefCents)} />
          <Row label="Klant omzet" value={formatEuro(now.clientCents)} />
          <Row label="Tariefmarge" value={formatEuro(now.clientCents - now.chefCents)} bold />
        </dl>
        {surcharge ? <p className="mt-3 text-xs text-ink-700">{surcharge}</p> : null}
        {corrections.length > 0 ? (
          <p className="mt-3 text-xs text-ink-700">Dit zijn de bedragen na de laatste correctie.</p>
        ) : null}
        {credited.map((note) => (
          <p key={note} className="mt-3 text-xs text-ink-700">
            {note}
          </p>
        ))}
      </div>

      {/* Corrections */}
      {corrections.length > 0 ? (
        <div className="mt-6 rounded-lg border border-ink-200 bg-white p-6">
          <h2 className="font-serif text-lg text-ink-900">Correcties na goedkeuring</h2>
          <p className="mt-1 text-xs text-ink-500">
            Hierboven bij ‘Ingevulde uren’ staat wat is goedgekeurd. De onderste correctie geldt nu.
          </p>
          <ul className="mt-4 space-y-4 text-sm text-ink-700">
            {corrections.map((c) => (
              <li key={c.id} className="border-t border-ink-100 pt-3">
                <p className="text-ink-900">
                  {formatDutchDateTime(c.madeAt)} · {c.madeBy ?? "kantoor"} · {c.reason}
                </p>
                <p className="mt-1">
                  {c.workedMinutes === 0
                    ? "Er is niet gewerkt."
                    : `${formatDutchTime(c.startedAt!)} – ${formatDutchTime(c.endedAt!)}, ${c.breakMinutes} min pauze, ${formatWorkedMinutes(c.workedMinutes!)}, per uur ${formatEuro(c.chefRateCents!)} voor de chef en ${formatEuro(c.clientRateCents!)} voor de klant.`}
                </p>
                <p className="mt-1">
                  Verschil voor de chef {formatEuro(c.chefDeltaCents)}:{" "}
                  {c.chefDeltaCents === 0
                    ? "niets te verrekenen."
                    : c.batchId
                      ? "zit in een payroll-batch."
                      : onChefInvoice.has(c.id)
                        ? "staat op een goedgekeurde factuur van de chef."
                        : NOT_SETTLED[chefGetsIt(ctx)]}
                </p>
                <p className="mt-1">
                  Verschil voor de klant {formatEuro(c.clientDeltaCents)}:{" "}
                  {c.clientDeltaCents === 0
                    ? "niets te verrekenen."
                    : !c.invoiceNumber
                      ? ctx.creditedForGood
                        ? "komt niet op een factuur, want deze uren zijn definitief gecrediteerd."
                        : "nog niet op een factuur."
                      : isDraftNumber(c.invoiceNumber)
                        ? "staat op een conceptfactuur."
                        : `staat op factuur ${c.invoiceNumber}.`}
                </p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Timeline */}
      <div className="mt-6">
        <TrustTimeline steps={timelineDots(ctx.h)} />
      </div>

      {/* Action */}
      {hasActions ? (
        <section className="mt-8 space-y-6">
          {okMsg ? (
            <p className="rounded border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm text-emerald-700">
              {okMsg}
            </p>
          ) : null}
          {errorMsg ? (
            <p className="rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
              {errorMsg}
            </p>
          ) : null}

          {/* Existing approve/reject — ONLY from client_signed (unchanged). */}
          {canApprove ? (
            <div className="space-y-4">
              <form action={approve} className="inline">
                <input type="hidden" name="hoursId" value={id} />
                <button
                  type="submit"
                  className="rounded-full bg-emerald-600 px-6 py-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-emerald-700"
                >
                  ✓ Goedkeuren
                </button>
              </form>

              <AdminRejectForm hoursId={id} rejectAction={reject} />
            </div>
          ) : null}

          {/* Approves a row that the client did not sign. */}
          {canFinalize ? (
            <HoursFinalizeForm hoursId={id} finalizeAction={finalizeHours} />
          ) : null}

          {/* Change the actual numbers (until the approval). */}
          {canEdit ? (
            <div>
              <HoursCorrectForm
                hoursId={id}
                editAction={editHours}
                {...figures}
                adminNotes={ctx.h.adminNotes ?? ""}
                signedByClient={status === "client_signed"}
              />
            </div>
          ) : null}

          {/* Correct approved hours. Fresh after every correction. */}
          {canCorrect ? (
            <div>
              <ApprovedHoursForm
                key={now.lastCorrectionId}
                hoursId={id}
                correctAction={correctHours}
                basedOn={now.lastCorrectionId}
                whoHears={whoHears}
                {...figures}
              />
            </div>
          ) : null}

          {/* Void (any status except exported/void). */}
          {claim ? (
            <p className="text-sm text-ink-700">
              {claimText(claim, ctx)}{" "}
              {mayOpenInvoice && claim.kind === "invoice" ? (
                <Link href={`/admin/business/invoices/${claim.invoiceId}`} className="text-burgundy underline">
                  Open de factuur
                </Link>
              ) : null}
            </p>
          ) : canVoid ? (
            <HoursVoidForm hoursId={id} voidAction={voidHours} />
          ) : null}
        </section>
      ) : (
        <section className="mt-8 rounded-lg border border-ink-200 bg-white p-4 text-sm text-ink-700">
          Geen actie nodig — status: <strong>{humanStatus(ctx.h.status)}</strong>.
        </section>
      )}
    </div>
  );
}

/** The surcharge in the amounts on the page or, before the approval, the one that is still to come. */
async function surchargeText(now: CurrentHours, open: boolean): Promise<string | null> {
  const amounts = (chef: number, client: number) => `voor de chef ${formatEuro(chef)}, voor de klant ${formatEuro(client)}`;
  if (open) {
    const expected = await berekenToeslagenVoorUren(now);
    const chef = expected.reduce((sum, t) => sum + t.chefAmountCents, 0);
    const client = expected.reduce((sum, t) => sum + t.clientAmountCents, 0);
    if (!chef && !client) return null;
    return `Bij het goedkeuren komt er met de regels van nu toeslag bij: ${amounts(chef, client)} (${expected.map((t) => `${t.label}, ${t.minuten} min`).join("; ")}).`;
  }
  if (!now.chefSurchargeCents && !now.clientSurchargeCents) return null;
  const inside = `Hierin zit toeslag: ${amounts(now.chefSurchargeCents, now.clientSurchargeCents)}`;
  if (now.lastCorrectionId) return `${inside}. Bij de correctie is de toeslag opnieuw uitgerekend.`;
  const stored = (await getToeslagenVoorUren([now.hoursId])).get(now.hoursId) ?? [];
  return `${inside} (${stored.map((t) => `${t.label}, ${t.minuten} min`).join("; ")}).`;
}

/** What the client does not pay of the amount on the page, because a credit invoice took it back for good. */
async function creditedNotes(now: CurrentHours, { creditedForGood }: PaidSoFar): Promise<string[]> {
  if (creditedForGood) return ["Deze uren zijn definitief gecrediteerd. De klant betaalt ze niet."];
  const credited = creditedCents(now);
  if (credited === 0) return [];
  const notes = [`${creditedText(credited)} De klant betaalt ${formatEuro(now.clientCents - credited)}.`];
  // First corrected and then credited: the credit invoice took back the whole line, and the correction a part of it.
  const notWorked = now.workedMinutes === 0;
  const same = now.lastCorrectionId ? await previewCorrection({ ...now, notWorked }) : null;
  if (same?.ok && same.preview.chefDeltaCents === 0 && same.preview.clientDeltaCents > 0) {
    notes.push(
      `De klant krijgt ${formatEuro(same.preview.clientDeltaCents)} dubbel terug: met een correctie en met een creditfactuur. ${
        notWorked
          ? "Zet hieronder het vinkje bij ‘Er is niet gewerkt’ en leg dat nog een keer vast"
          : "Corrigeer de uren hieronder zonder iets te veranderen"
      }, dan komt dat bedrag weer op de volgende factuur.`,
    );
  }
  return notes;
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div>
      <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
        {label}
      </p>
      <p className={bold ? "mt-1 font-mono text-base text-ink-900" : "mt-1 font-mono text-sm text-ink-900"}>
        {value}
      </p>
    </div>
  );
}
