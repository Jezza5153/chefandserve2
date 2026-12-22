/**
 * /admin/business/hours/[id] — admin detail page for one shift_hours row.
 *
 * PR-CHEF-1. Minimal end-to-end: shows trust timeline + margin + approve/
 * reject buttons. The bulk-approve queue + dispute UX is PR-CHEF-3.
 *
 * The server actions only check the right and pick the message. The work is in
 * `domain/hours.ts` and `domain/hours-admin.ts`, shared with the queue and the assistant.
 */

import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { HumanStatusBadge } from "@/components/hours/HumanStatusBadge";
import { TrustTimeline } from "@/components/hours/TrustTimeline";
import { AdminRejectForm } from "./AdminRejectForm";
import { HoursCorrectForm, HoursVoidForm } from "./HoursOpsForms";
import { db } from "@/lib/db/client";
import { approveHoursRow, rejectHoursRow } from "@/lib/domain/hours";
import {
  adminEditHours,
  findHoursClaim,
  voidHours as voidHoursRow,
  type HoursClaim,
} from "@/lib/domain/hours-admin";
import {
  chefs,
  clients,
  shiftHours,
  shifts,
} from "@/lib/db/schema";
import {
  approvalRefusedText,
  computeChefAmountCents,
  formatEuro,
  formatWorkedMinutes,
  humanStatus,
  timelineDots,
  type HoursStatus,
} from "@/lib/hours-labels";
import { requirePermission } from "@/lib/permissions";

export const metadata = { title: "Uren keuren", robots: { index: false } };
export const dynamic = "force-dynamic";

/* -------- helpers ------------------------------------------------------ */

async function loadFull(id: string) {
  const [row] = await db
    .select({
      h: shiftHours,
      chefName: chefs.fullName,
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

function shiftDateLabel(d: Date | string): string {
  return new Date(d).toLocaleDateString("nl-NL", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

/* -------- server actions ----------------------------------------------- */

async function approve(formData: FormData) {
  "use server";
  await approveFrom(formData, ["client_signed"]);
}

// Both approve buttons; they differ only in the statuses they accept.
async function approveFrom(formData: FormData, fromStatuses: HoursStatus[]) {
  const session = await requirePermission("hours", "approve");
  const id = String(formData.get("hoursId") ?? "");
  if (!id) return;

  const result = await approveHoursRow({
    hoursId: id,
    approverUserId: session.user.id,
    fromStatuses,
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

// Correct the actual numbers on a row (admin). Recomputes worked-minutes in
// the domain layer; keeps the current status. Blocked for exported/void.
async function editHours(formData: FormData) {
  "use server";
  const session = await requirePermission("hours", "approve");
  const id = String(formData.get("hoursId") ?? "");
  if (!id) return;

  const startedAt = new Date(String(formData.get("startedAt") ?? ""));
  const endedAt = new Date(String(formData.get("endedAt") ?? ""));
  if (Number.isNaN(startedAt.getTime()) || Number.isNaN(endedAt.getTime())) {
    redirect(`/admin/business/hours/${id}?error=invalid-dates`);
  }
  const breakMinutes = parseInt(String(formData.get("breakMinutes") ?? "0"), 10);

  const chefRateRaw = String(formData.get("chefRateEur") ?? "").trim();
  const clientRateRaw = String(formData.get("clientRateEur") ?? "").trim();
  const chefRateCents = chefRateRaw
    ? Math.round(Number(chefRateRaw) * 100)
    : undefined;
  const clientRateCents = clientRateRaw
    ? Math.round(Number(clientRateRaw) * 100)
    : undefined;

  const adminNotesRaw = String(formData.get("adminNotes") ?? "").trim();
  const adminNotes = adminNotesRaw.length > 0 ? adminNotesRaw : null;

  const result = await adminEditHours({
    hoursId: id,
    actorUserId: session.user.id,
    startedAt,
    endedAt,
    breakMinutes: Number.isNaN(breakMinutes) ? 0 : breakMinutes,
    chefRateCents,
    clientRateCents,
    adminNotes,
  });

  if (!result.ok) {
    if (result.reason === "end-before-start") {
      redirect(`/admin/business/hours/${id}?error=end-before-start`);
    }
    redirect(`/admin/business/hours/${id}?error=stale`);
  }

  redirect(`/admin/business/hours/${id}?ok=edited`);
}

// Manual finalize/override: approve a row that never went through client-sign.
async function finalizeHours(formData: FormData) {
  "use server";
  await approveFrom(formData, [
    "draft",
    "submitted",
    "client_signed",
    "client_rejected",
    "admin_rejected",
  ]);
}

// Void a row (no-show / cancelled after completion). Blocked for exported, billed or paid.
async function voidHours(formData: FormData) {
  "use server";
  const session = await requirePermission("hours", "approve");
  const id = String(formData.get("hoursId") ?? "");
  if (!id) return;
  const reason = String(formData.get("reason") ?? "").trim();

  const result = await voidHoursRow({
    hoursId: id,
    actorUserId: session.user.id,
    reason,
  });

  if (!result.ok) {
    if (result.reason === "reason-too-short") {
      redirect(`/admin/business/hours/${id}?error=reason-too-short`);
    }
    if (result.reason === "on-invoice" || result.reason === "in-payroll") {
      redirect(`/admin/business/hours/${id}?error=not-voided`);
    }
    redirect(`/admin/business/hours/${id}?error=stale`);
  }

  redirect("/admin/business/hours?ok=voided");
}

/* -------- page --------------------------------------------------------- */

export default async function AdminHoursDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  await requirePermission("hours", "approve");
  const { id } = await params;
  const sp = await searchParams;
  const ctx = await loadFull(id);
  if (!ctx) notFound();

  const chefCost = computeChefAmountCents(
    ctx.h.workedMinutes,
    ctx.h.chefRateCents,
  );
  const clientRev = computeChefAmountCents(
    ctx.h.workedMinutes,
    ctx.h.clientRateCents,
  );
  const margin = clientRev - chefCost;
  const status = ctx.h.status;
  // Existing approve/reject path — ONLY from client_signed (unchanged).
  const canApprove = status === "client_signed";
  // Hours-ops gating:
  const isLocked = status === "exported" || status === "void";
  // Correct: any status EXCEPT exported/void AND not admin_approved. An
  // approved row is read-only in place — post-approval corrections need the
  // future shift_hour_corrections subsystem (PR-CHEF-7), so hide the form.
  const canEdit = !isLocked && status !== "admin_approved";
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
  const hasActions = canApprove || canEdit || canVoid || canFinalize;

  const errorMsg =
    sp.error === "reason-required"
      ? "Geef een reden (minimaal 5 tekens) waarom je terugzet."
      : sp.error === "reason-too-short"
        ? "Geef een reden (minimaal 3 tekens) waarom de uren vervallen."
        : sp.error === "end-before-start"
          ? "Het einde moet ná het begin liggen."
          : sp.error === "invalid-dates"
            ? "Begin- en eindtijd zijn ongeldig."
            : sp.error === "not-voided"
              ? "De uren zijn niet vervallen. Hieronder staat waarom."
              : sp.error === "no_rate" || sp.error === "stale"
                ? approvalRefusedText(sp.error)
                : null;
  const okMsg =
    sp.ok === "edited"
      ? "Uren bijgewerkt."
      : sp.ok === "approved"
        ? "Uren goedgekeurd."
        : sp.ok === "voided"
          ? "Uren gemarkeerd als vervallen."
          : null;

  // Prefill values for the correction form (local wall-clock + euros).
  const startedAtLocal = toDatetimeLocal(ctx.h.startedAt);
  const endedAtLocal = toDatetimeLocal(ctx.h.endedAt);
  const chefRateEur = (ctx.h.chefRateCents / 100).toFixed(2);
  const clientRateEur = (ctx.h.clientRateCents / 100).toFixed(2);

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
        {shiftDateLabel(ctx.shiftStart)} · {ctx.shiftRole}
        {ctx.shiftLocation ? ` · ${ctx.shiftLocation}` : null}
      </p>

      <div className="mt-4 flex items-center gap-2">
        <HumanStatusBadge status={ctx.h.status} />
        <span className="text-sm text-ink-700">{humanStatus(ctx.h.status)}</span>
      </div>

      {/* Receipt */}
      <div className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
        <h2 className="font-serif text-lg text-ink-900">Ingevulde uren</h2>
        <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
          <Row label="Gepland" value={`${formatTime(ctx.shiftStart)} – ${formatTime(ctx.shiftEnd)}`} />
          <Row label="Ingevuld" value={`${formatTime(ctx.h.startedAt)} – ${formatTime(ctx.h.endedAt)}`} />
          <Row label="Pauze" value={`${ctx.h.breakMinutes} min`} />
          <Row label="Totaal" value={formatWorkedMinutes(ctx.h.workedMinutes)} />
        </dl>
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
          <Row label="Chef kost" value={formatEuro(chefCost)} />
          <Row label="Klant omzet" value={formatEuro(clientRev)} />
          <Row label="Marge" value={formatEuro(margin)} bold />
        </dl>
      </div>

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

          {/* Manual finalize/override — approves a row that skipped client-sign. */}
          {canFinalize ? (
            <div>
              <form action={finalizeHours} className="inline">
                <input type="hidden" name="hoursId" value={id} />
                <button
                  type="submit"
                  className="rounded-full bg-emerald-600 px-6 py-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-emerald-700"
                >
                  ✓ Goedkeuren (handmatig)
                </button>
              </form>
              <p className="mt-2 text-xs text-ink-500">
                Keurt deze uren direct goed — ook zonder akkoord van de klant.
                Zet payroll, notificaties en mails in gang zoals een normale
                goedkeuring.
              </p>
            </div>
          ) : null}

          {/* Correct the actual numbers (any status except exported/void). */}
          {canEdit ? (
            <HoursCorrectForm
              hoursId={id}
              editAction={editHours}
              startedAtLocal={startedAtLocal}
              endedAtLocal={endedAtLocal}
              breakMinutes={ctx.h.breakMinutes}
              chefRateEur={chefRateEur}
              clientRateEur={clientRateEur}
              adminNotes={ctx.h.adminNotes ?? ""}
            />
          ) : null}

          {/* Void (any status except exported/void). */}
          {claim ? (
            <p className="text-sm text-ink-700">{claimText(claim)}</p>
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

/** Why these hours cannot be voided, and what to do first. */
function claimText(claim: HoursClaim): string {
  if (claim.kind === "payroll") {
    return claim.cancellable
      ? "Deze uren zitten in een payroll-batch en worden daarmee uitbetaald. Annuleer eerst die batch bij Payroll, daarna kun je de uren laten vervallen."
      : "Deze uren zitten in een payroll-batch die al is geëxporteerd. Je kunt ze niet meer laten vervallen.";
  }
  return claim.cancellable
    ? `Deze uren staan op factuur ${claim.number}. Laat eerst die factuur vervallen, daarna kun je de uren laten vervallen.`
    : `Deze uren staan op factuur ${claim.number} en die is al afgehandeld. Je kunt ze niet meer laten vervallen.`;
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

function formatTime(d: Date | string): string {
  return new Date(d).toLocaleTimeString("nl-NL", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Date → local wall-clock "YYYY-MM-DDTHH:mm" for a datetime-local input. */
function toDatetimeLocal(d: Date | string): string {
  const dt = new Date(d);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}` +
    `T${pad(dt.getHours())}:${pad(dt.getMinutes())}`
  );
}
