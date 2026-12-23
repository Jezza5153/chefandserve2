/**
 * /chef/shifts/[placementId] — shift detail + accept/reject + cancel + contact.
 *
 * PR-CHEF-5 additions:
 *   - Cancel-shift flow with severity tiers (safe / caution / urgent)
 *   - Urgent tier shows "Bel Maarten" tel: CTA
 *   - Contact card: who to ask for on the day itself, Google Maps route, WhatsApp link
 *   - Rejection reason (<details> reveal) on the Niet beschikbaar button
 *
 * Accept, decline and cancel live in src/lib/domain/chef-response.ts.
 */

import { and, eq, inArray, isNull } from "drizzle-orm";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { ArrivalTrust } from "./ArrivalTrust";
import { CancelShiftSection } from "./CancelShiftSection";
import { RejectWithReason } from "./RejectWithReason";
import { ShiftSignals } from "./ShiftSignals";
import { CallOffice } from "@/components/CallOffice";
import { OfflineCopy, OfflineNotice } from "@/components/chef/OfflineCopy";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { arrivalTrustEnabled } from "@/lib/domain/arrival";
import { addressOnPage, shiftAddress } from "@/lib/domain/chef-today";
import { onsiteContact } from "@/lib/domain/onsite-contact";
import { changedTerms, termsFor, whenInFull, type ChangedTerm } from "@/lib/domain/shift-changes";
import {
  asShiftSignalKind,
  recordShiftSignal,
  shiftSignalsEnabled,
} from "@/lib/domain/shift-signals";
import {
  asChefClientPref,
  getChefClientPref,
  setChefClientPref,
} from "@/lib/domain/chef-client-prefs";
import { db } from "@/lib/db/client";
import {
  chefs,
  clients,
  placements,
  shifts,
} from "@/lib/db/schema";
import { recordAuditFromRequest } from "@/lib/audit";
import { tierForShift, asCancelReason } from "@/lib/cancellation-severity";
import { formatDutchDateTime, formatDutchDay, formatDutchStamp } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { formatSegment } from "@/lib/labels";
import { answerOffer, cancelPlacementByChef, type ChefCancelResult, type OfferResult } from "@/lib/domain/chef-response";
import { listVisibleComments } from "@/lib/domain/comments";
import { getI18n } from "@/lib/i18n/server";
import { fill, INTL_TAG } from "@/lib/i18n/locales";
import { type Dict } from "@/lib/i18n/get-dict";
import { roleIn } from "@/lib/i18n/in-words";
import { requireAuth } from "@/lib/permissions";
import { whatsAppLink } from "@/lib/phone";

export const metadata = { title: "Shift" };

/** Why a button here did nothing. "not-found" is no shift of this chef: that goes back to the dashboard. */
type Refusal = Exclude<Extract<OfferResult | ChefCancelResult, { ok: false }>["error"], "not-found">;

/** The chef said yes and did not go back on it, also when the work is done. */
const SAID_YES: (typeof placements.$inferSelect)["status"][] = ["accepted", "confirmed", "completed"];

/* -------- server action: accept or reject ---------------------------- */

async function respond(formData: FormData) {
  "use server";
  const session = await requireAuth();
  const placementId = String(formData.get("placementId") ?? "");
  const answer = String(formData.get("decision") ?? "");
  if (!placementId || (answer !== "accepted" && answer !== "rejected")) return;
  const proposedAt = new Date(String(formData.get("proposedAt")));

  const result = await answerOffer({
    chefUserId: session.user.id,
    placementId,
    answer,
    proposedAt: isNaN(proposedAt.getTime()) ? null : proposedAt,
    declineReason: String(formData.get("declineReason") ?? "").trim() || null,
    explanation: String(formData.get("rejectionReason") ?? ""),
  });
  if (!result.ok && result.error !== "not-found") {
    redirect(`/chef/shifts/${placementId}?error=${result.error}`);
  }
  redirect(`/chef?${!result.ok ? "gone" : answer === "accepted" ? "accepted" : "declined"}=1`);
}

/* -------- server action: cancel after acceptance --------------------- */

async function cancel(formData: FormData) {
  "use server";
  const session = await requireAuth();
  const placementId = String(formData.get("placementId") ?? "");
  const result = await cancelPlacementByChef({
    chefUserId: session.user.id,
    placementId,
    cancelReason: asCancelReason(String(formData.get("cancelReason") ?? "")),
    explanation: String(formData.get("reason") ?? ""),
  });
  if (!result.ok && result.error !== "not-found") {
    redirect(`/chef/shifts/${placementId}?error=${result.error}`);
  }
  redirect(result.ok ? "/chef?cancelled=1" : "/chef?gone=1");
}

/* -------- server action: post-shift return-thumb (PR-INTEL-P5) -------- */
/* OBSERVE/NUDGE: one tap after a worked shift → placements.chef_return_signal.
   Internal preference signal — feeds match.intel (the chef×klant fit the AI
   reads). Never shown to klanten. Ownership-scoped; the chef can change it. */

async function recordReturnSignal(formData: FormData) {
  "use server";
  const session = await requireAuth();
  const placementId = String(formData.get("placementId") ?? "");
  const signal = String(formData.get("signal") ?? "");
  if (!placementId || (signal !== "up" && signal !== "down")) {
    redirect(`/chef/shifts/${placementId}`);
  }

  // Auth IS the lookup — scope the write to the caller's own placement.
  const chef = await db.query.chefs.findFirst({
    where: eq(chefs.userId, session.user.id),
  });
  if (!chef) redirect("/chef");

  const updated = await db
    .update(placements)
    .set({ chefReturnSignal: signal === "up", updatedAt: new Date() })
    .where(and(eq(placements.id, placementId), eq(placements.chefId, chef.id)))
    .returning({ id: placements.id });
  if (updated.length === 0) {
    redirect(`/chef/shifts/${placementId}?error=stale`);
  }

  await recordAuditFromRequest({
    userId: session.user.id,
    action: "placements.chef_return_signal",
    resource: "placements",
    resourceId: placementId,
    after: { returnSignal: signal === "up" },
  });

  redirect(`/chef/shifts/${placementId}?ok=return`);
}

/* -------- server action: in-shift status signal (CHEF-PR3) ----------- */

async function recordSignal(formData: FormData) {
  "use server";
  const session = await requireAuth();
  const placementId = String(formData.get("placementId") ?? "");
  const kind = asShiftSignalKind(String(formData.get("kind") ?? ""));
  const detail = String(formData.get("detail") ?? "");
  if (!placementId || !kind) redirect(`/chef/shifts/${placementId}`);

  // Auth IS the lookup — resolve the caller's chef; the domain re-checks ownership.
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  if (!chef) redirect("/chef");

  const sent = await recordShiftSignal({ chefId: chef.id, placementId, kind: kind!, detail });
  redirect(`/chef/shifts/${placementId}?${sent.ok ? "ok=signal" : "error=signal"}`);
}

/* -------- server action: chef→klant preference (CHEF-PR1) ------------ */

async function setClientPref(formData: FormData) {
  "use server";
  const session = await requireAuth();
  const placementId = String(formData.get("placementId") ?? "");
  const raw = String(formData.get("pref") ?? "");
  const pref = raw === "none" ? null : asChefClientPref(raw);
  if (!placementId || (raw !== "none" && pref === null)) {
    redirect(`/chef/shifts/${placementId}`);
  }
  // Auth IS the lookup: the client is the one of a shift this chef said yes to, never one from the form.
  const [mine] = await db
    .select({ chefId: placements.chefId, clientId: shifts.clientId })
    .from(placements)
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .where(
      and(
        eq(placements.id, placementId),
        eq(chefs.userId, session.user.id),
        inArray(placements.status, SAID_YES),
      ),
    );
  if (!mine) redirect("/chef?gone=1");
  await setChefClientPref({ ...mine, pref });
  redirect(`/chef/shifts/${placementId}?ok=pref`);
}

/* -------- page ------------------------------------------------------- */

/** A pill that a thumb can hit. Its own colours come on top. */
const PILL =
  "inline-flex min-h-11 max-w-full items-center rounded-full px-5 py-2 text-left font-ui text-[11px] font-medium uppercase tracking-[0.12em]";

/** With `?offline=1` this is the copy that public/sw.js keeps on the phone: without pay and without buttons. */
export default async function ChefShiftDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ placementId: string }>;
  searchParams: Promise<{ error?: string; ok?: string; offline?: string }>;
}) {
  const session = await requireAuth();
  const { locale, dict: t } = await getI18n();
  const { placementId } = await params;
  const sp = await searchParams;

  const placement = await db.query.placements.findFirst({
    where: eq(placements.id, placementId),
  });
  // A draft is a plan of the office: the chef has not been asked yet.
  if (!placement || placement.status === "draft") notFound();

  const chef = await db.query.chefs.findFirst({
    where: eq(chefs.id, placement.chefId),
  });
  if (!chef || chef.userId !== session.user.id) {
    if (!session.user.roles.includes("super_admin")) notFound();
  }

  const shift = await db.query.shifts.findFirst({
    where: eq(shifts.id, placement.shiftId),
  });
  if (!shift) notFound();
  const client = await db.query.clients.findFirst({
    where: eq(clients.id, shift.clientId),
  });

  // CHEF-PR2 offer lifecycle: stamp first-open so the planner sees "gezien".
  // Best-effort, atomic (only while still proposed + unseen).
  if (placement.status === "proposed" && !placement.seenAt) {
    await db
      .update(placements)
      .set({ seenAt: new Date() })
      .where(
        and(
          eq(placements.id, placement.id),
          eq(placements.status, "proposed"),
          isNull(placements.seenAt),
        ),
      )
      .catch(() => {});
  }

  // Offer-status chip for an open proposal (verstuurd/gezien · reageer binnen / verlopen).
  const offerStatus = ((): { label: string; warn: boolean } | null => {
    if (placement.status !== "proposed") return null;
    const exp = placement.expiresAt ? new Date(placement.expiresAt) : null;
    if (exp && exp.getTime() < Date.now()) return { label: t.shiftDetail.offerExpired, warn: true };
    const seen = placement.seenAt ? t.shiftDetail.offerSeen : t.shiftDetail.offerSent;
    if (exp) {
      const hrs = Math.max(0, Math.round((exp.getTime() - Date.now()) / 3_600_000));
      return { label: fill(t.shiftDetail.offerRespondWithin, { seen, hours: hrs }), warn: hrs <= 4 };
    }
    return { label: seen, warn: false };
  })();

  // Messages Chef & Serve made visible to the chef on this placement (the admin
  // "Zichtbaar voor chef" thread — previously never rendered to the chef).
  const messages = await listVisibleComments(placement.id, { kind: "chef" });

  const errors: Record<Refusal, string> = {
    "reason-required": t.shiftDetail.errReasonRequired,
    "cannot-cancel": t.shiftDetail.errCannotCancel,
    stale: t.shiftDetail.errStale,
    changed: t.shiftDetail.errChanged,
    past: t.shiftDetail.errPast,
    expired: t.shiftDetail.errExpired,
    overlap: t.shiftDetail.errOverlap,
    full: t.shiftDetail.errFull,
    "working-time": t.shiftDetail.errWorkingTime,
  };
  const errorMsg = sp.error && Object.hasOwn(errors, sp.error) ? errors[sp.error as Refusal] : null;
  const answers = {
    signal: t.shiftDetail.signalSuccess,
    pref: t.shiftDetail.prefSaved,
    return: t.shiftDetail.returnThanks,
    claimed: t.shifts.ok.claimed,
  };
  const okMsg = sp.ok && Object.hasOwn(answers, sp.ok) ? answers[sp.ok as keyof typeof answers] : null;

  const now = new Date();
  const live = sp.offline !== "1";
  // Only on the phone of the chef himself, also not when somebody looks along.
  const ownPhone = chef?.userId === session.user.id && !session.user.impersonator;
  const offlineNotice = fill(t.shiftDetail.offline, { time: formatDutchDateTime(now, undefined, INTL_TAG[locale]) });
  const when = whenInFull(shift.startsAt, shift.endsAt, INTL_TAG[locale]);
  const clientPlace = client ?? { shiftAddress: null, address: null, city: null };
  const address = addressOnPage(shiftAddress(shift, clientPlace), t.calendar.noAddressYet);
  const rateCents = placement.chefRateCents ?? shift.chefRateCents;
  const changed =
    placement.status === "proposed" && placement.changedFrom
      ? changedTerms(
          placement.changedFrom,
          termsFor(shift, placement.chefRateCents),
          clientPlace,
          INTL_TAG[locale],
        ).filter((term) => live || term.what !== "rate")
      : [];
  const practicalLabels = t.shiftDetail.practicalLines;
  // Who to ask for and where to report: null until the chef has said yes.
  const contact = await onsiteContact(placement.id);
  const practical = (Object.keys(practicalLabels) as (keyof typeof practicalLabels)[]).flatMap((field) => {
    const text =
      field === "arrivalInstructions"
        ? contact?.arrival
        : // What this shift asks somebody to wear goes before what the client asks for in general.
          (field === "dressCodeDefault" && shift.dressCode?.trim()) || client?.[field]?.trim();
    return text ? [{ label: practicalLabels[field], text }] : [];
  });
  // Saying yes is no longer possible: say why, and leave only "niet beschikbaar".
  const offerClosed =
    placement.status !== "proposed"
      ? null
      : shift.startsAt <= now
        ? t.shiftDetail.errPast
        : placement.expiresAt && placement.expiresAt <= now
          ? t.shiftDetail.errExpired
          : null;

  const tier = tierForShift(shift.startsAt);
  const canCancel = ["accepted", "confirmed"].includes(placement.status) && shift.endsAt > now;
  // PR-INTEL-P5: ask the return-thumb once the chef has actually worked here
  // (shift ended + they were committed). The answer feeds match.intel.
  const isPastWorked =
    new Date(shift.endsAt).getTime() < Date.now() &&
    SAID_YES.includes(placement.status);

  // CHEF-PR1: the chef can set a preference for THIS klant once they've engaged
  // (accepted/confirmed/completed). Feeds matching (soft, flag-gated).
  const canSetClientPref =
    !!chef && !!client && SAID_YES.includes(placement.status);
  const clientPref = canSetClientPref ? await getChefClientPref(chef!.id, client!.id) : null;

  return (
    <div>
      {!ownPhone ? null : live ? (
        <OfflineCopy placementId={placement.id} userId={session.user.id} seenAt={now.toISOString()} notice={offlineNotice} />
      ) : (
        <div data-offline-copy={session.user.id} data-label={offlineLabel(`${when} · ${client?.companyName ?? ""}`)}>
          <OfflineNotice>{offlineNotice}</OfflineNotice>
        </div>
      )}
      <div className="mb-4">
        <Link
          href="/chef"
          className="-my-1 inline-flex min-h-11 items-center font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
        >
          {t.shiftDetail.backDashboard}
        </Link>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
          {placement.status === "proposed" ? t.shiftDetail.proposalLabel : t.shiftDetail.shiftLabel}
        </p>
        {offerStatus && (
          <span
            className={`rounded-full px-2 py-0.5 font-ui text-[10px] font-medium ${
              offerStatus.warn ? "bg-burgundy/10 text-burgundy" : "bg-bg-gray text-ink-600"
            }`}
          >
            {offerStatus.label}
          </span>
        )}
      </div>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">
        {roleIn(t, shift.roleNeeded)}
        {shift.segment && (
          <span className="ml-2 text-ink-500">· {formatSegment(shift.segment)}</span>
        )}
      </h1>
      <p className="mt-2 text-sm text-ink-700">{client?.companyName ?? "—"}</p>

      {sp.error === "signal" ? (
        <p role="alert" className="mt-4 rounded border border-burgundy/30 bg-burgundy/5 px-4 py-3 text-sm text-burgundy">
          {t.shiftDetail.errSignal} <CallOffice locale={locale} />
        </p>
      ) : null}
      {okMsg ? (
        <p role="status" className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          {okMsg}
        </p>
      ) : null}
      {errorMsg && errorMsg !== offerClosed ? (
        <p role="alert" className="mt-4 rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          {errorMsg}
        </p>
      ) : null}

      {changed.length > 0 ? <WhatChanged changed={changed} t={t} /> : null}

      {/* Shift details */}
      <div className="mt-8 grid gap-3 rounded-lg border border-ink-200 bg-white p-6">
        <Row label={t.shiftDetail.rowWhen} value={when} />
        <Row label={t.shiftDetail.rowLocation} value={address.text ?? "—"} />
        {live ? (
          <Row
            label={t.shiftDetail.rowCompensation}
            value={
              rateCents
                ? fill(t.shiftDetail.ratePerHour, { rate: formatEuro(rateCents) })
                : t.shiftDetail.ratePending
            }
          />
        ) : null}
        {/* PR-CHEF-2b: only the chef-visible channel is shown — never shift.notes. */}
        {shift.chefVisibleNotes ? (
          <Row label={t.shiftDetail.infoFromStaff} value={shift.chefVisibleNotes} />
        ) : null}
      </div>

      {/* Only what the office released for chefs: the notes about a client stay in the office. */}
      {practical.length > 0 ? (
        <section className="mt-6 rounded-lg border border-ink-200 bg-white p-6">
          <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">{t.shiftDetail.practical}</h2>
          <div className="mt-3 grid gap-3">
            {practical.map((line) => (
              <Row key={line.label} label={line.label} value={line.text} />
            ))}
          </div>
        </section>
      ) : null}

      {/* CHEF-PR3: shift brief — requirements + per-hotel non-negotiables */}
      {(shift.languageRequired ||
        shift.minExperience != null ||
        shift.kitchenType ||
        shift.soloOrTeam ||
        shift.serviceStyle ||
        shift.parkingAvailable ||
        shift.mealIncluded ||
        shift.startFlexible ||
        (client?.nonNegotiables?.length ?? 0) > 0) && (
        <section className="mt-6 rounded-lg border border-ink-200 bg-white p-6">
          <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">{t.shiftDetail.briefLabel}</p>
          <div className="mt-3 grid gap-3">
            {shift.languageRequired ? <Row label={t.shiftDetail.language} value={shift.languageRequired} /> : null}
            {shift.minExperience != null ? (
              <Row label={t.shiftDetail.minExperience} value={fill(t.shiftDetail.yearsValue, { years: shift.minExperience })} />
            ) : null}
            {shift.kitchenType ? <Row label={t.shiftDetail.kitchen} value={shift.kitchenType} /> : null}
            {shift.soloOrTeam ? (
              <Row label={t.shiftDetail.deployment} value={shift.soloOrTeam === "solo" ? t.shiftDetail.solo : t.shiftDetail.team} />
            ) : null}
            {shift.serviceStyle ? (
              <Row
                label={t.shiftDetail.service}
                value={
                  shift.serviceStyle === "prep"
                    ? t.shiftDetail.servicePrep
                    : shift.serviceStyle === "live"
                      ? t.shiftDetail.serviceLive
                      : shift.serviceStyle === "buffet"
                        ? t.shiftDetail.serviceBuffet
                        : shift.serviceStyle === "fine_dining"
                          ? t.shiftDetail.serviceFineDining
                          : shift.serviceStyle
                }
              />
            ) : null}
          </div>

          {(shift.parkingAvailable || shift.mealIncluded || shift.startFlexible) && (
            <div className="mt-3 flex flex-wrap gap-1.5 text-[11px] text-ink-600">
              {shift.parkingAvailable ? (
                <span className="rounded-full bg-bg-gray px-2 py-0.5">{t.shifts.parking}</span>
              ) : null}
              {shift.mealIncluded ? (
                <span className="rounded-full bg-bg-gray px-2 py-0.5">{t.shifts.mealIncluded}</span>
              ) : null}
              {shift.startFlexible ? (
                <span className="rounded-full bg-bg-gray px-2 py-0.5">{t.shifts.flexibleStart}</span>
              ) : null}
            </div>
          )}

          {client?.nonNegotiables && client.nonNegotiables.length > 0 ? (
            <div className="mt-4">
              <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
                {t.shiftDetail.nonNegotiables}
                {client.companyName ? fill(t.shiftDetail.nonNegotiablesAt, { client: client.companyName }) : ""}
              </p>
              <ul className="mt-1.5 space-y-1 text-sm text-ink-800">
                {client.nonNegotiables.map((n) => (
                  <li key={n} className="flex gap-2">
                    <span className="text-burgundy">✓</span>
                    <span>{n}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <p className="mt-4 text-xs text-ink-600">
            {t.shiftDetail.questionBeforeShift}{" "}
            <CallOffice locale={locale} />
          </p>
        </section>
      )}

      {client && ["accepted", "confirmed"].includes(placement.status) && (
        <ContactCard
          name={contact?.name ?? client.companyName}
          phone={contact?.phone ?? null}
          mapUrl={address.map}
          t={t}
        />
      )}

      {/* CHEF-PR3: Arrival Trust — on-device 1 km check in the 20 min pre-shift (dark behind flag) */}
      {live &&
        arrivalTrustEnabled() &&
        ["accepted", "confirmed"].includes(placement.status) &&
        shift.latitude != null &&
        shift.longitude != null && (
          <ArrivalTrust
            shiftId={shift.id}
            startsAtMs={new Date(shift.startsAt).getTime()}
            lat={Number(shift.latitude)}
            lng={Number(shift.longitude)}
          />
        )}

      {/* CHEF-PR3: in-shift one-tap status signals — accepted/confirmed + shift not over yet */}
      {live &&
        shiftSignalsEnabled() &&
        ["accepted", "confirmed"].includes(placement.status) &&
        new Date(shift.endsAt).getTime() > Date.now() && (
          <ShiftSignals placementId={placement.id} recordAction={recordSignal} />
        )}

      {/* Decision form (proposed only) */}
      {live && placement.status === "proposed" ? (
        <section className="mt-8">
          <h2 className="font-serif text-xl text-ink-900">{t.shiftDetail.decisionHeading}</h2>
          <p className="mt-1 text-sm text-ink-700">{offerClosed ?? t.shiftDetail.decisionSubtext}</p>
          <div className="mt-4 flex flex-wrap gap-3">
            {offerClosed ? null : (
              <form action={respond}>
                <input type="hidden" name="placementId" value={placement.id} />
                <input type="hidden" name="decision" value="accepted" />
                <input type="hidden" name="proposedAt" value={placement.proposedAt.toISOString()} />
                <SubmitButton
                  busyText={t.common.busy}
                  className={`${PILL} bg-emerald-600 text-white hover:bg-emerald-700`}
                >
                  {t.shiftDetail.acceptYes}
                </SubmitButton>
              </form>
            )}
            <RejectWithReason
              placementId={placement.id}
              proposedAt={placement.proposedAt.toISOString()}
              respondAction={respond}
            />
          </div>
          {offerClosed ? null : (
            <p className="mt-3 text-xs leading-relaxed text-ink-600">
              {t.shiftDetail.afterYes} {t.shiftDetail.acceptanceWarning}
            </p>
          )}
        </section>
      ) : (
        <section className="mt-8 rounded-lg border border-ink-200 bg-white p-4 text-sm text-ink-700">
          {t.shiftDetail.statusPrefix}{" "}
          <strong className="text-ink-900">
            {t.shifts.status[placement.status as keyof Dict["shifts"]["status"]] ?? placement.status}
          </strong>
          {placement.respondedAt &&
            ` · ${fill(t.shiftDetail.respondedOn, { date: formatDutchDay(placement.respondedAt, {}, INTL_TAG[locale]) })}`}
        </section>
      )}

      {/* Cancel section (accepted/confirmed only) */}
      {live && canCancel && (
        <CancelShiftSection
          placementId={placement.id}
          tier={tier}
          cancelAction={cancel}
        />
      )}

      {/* Post-shift return-thumb (PR-INTEL-P5) — worked-here, now past */}
      {live && isPastWorked && (
        <ReturnSignalSection
          placementId={placement.id}
          current={placement.chefReturnSignal}
          action={recordReturnSignal}
          t={t}
        />
      )}

      {/* CHEF-PR1: chef→klant preference (favourite / liever niet meer / alleen ...) */}
      {live && canSetClientPref && client ? (
        <ClientPrefSection
          placementId={placement.id}
          clientName={client.companyName}
          current={clientPref}
          action={setClientPref}
          t={t}
        />
      ) : null}

      {/* Berichten — chef-visible messages from Chef & Serve on this placement */}
      {messages.length > 0 ? (
        <section className="mt-8">
          <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            {t.shiftDetail.messagesHeading}
          </h2>
          <ul className="mt-3 space-y-2">
            {messages.map((m) => (
              <li key={m.id} className="rounded-lg border border-ink-200 bg-white p-3">
                <p className="whitespace-pre-wrap break-words text-sm text-ink-900">{m.body}</p>
                <p className="mt-1 text-[10px] text-ink-400">
                  {formatDutchStamp(m.createdAt, INTL_TAG[locale])}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/* -------- helpers ---------------------------------------------------- */

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="font-ui text-[10px] uppercase tracking-[0.2em] text-ink-500">
        {label}
      </p>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink-900">{value}</p>
    </div>
  );
}

/** public/sw.js reads this from the page as text: it holds nothing that HTML writes in another way. */
const offlineLabel = (label: string) => encodeURIComponent(label).replaceAll("'", "%27");

/** The offer as the chef read it before, next to how it is now. */
function WhatChanged({ changed, t }: { changed: ChangedTerm[]; t: Dict }) {
  const words = t.shiftDetail.changedOffer;
  const labels = {
    when: t.shiftDetail.rowWhen,
    where: t.shiftDetail.rowLocation,
    role: words.role,
    rate: t.shiftDetail.rowCompensation,
  };
  const show = (what: ChangedTerm["what"], text: string | null) => {
    if (what !== "rate") return text ?? "—";
    return text ? fill(t.shiftDetail.ratePerHour, { rate: text }) : t.shiftDetail.ratePending;
  };
  return (
    <section className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-5 text-sm text-ink-900">
      <h2 className="font-serif text-xl">{words.heading}</h2>
      <p className="mt-1">{words.explanation}</p>
      <table className="mt-3 w-full table-fixed text-left align-top">
        <thead className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-700">
          <tr>
            <th scope="col" className="w-1/4 pb-1">
              <span className="sr-only">{words.what}</span>
            </th>
            <th scope="col" className="pb-1 pr-3">{words.was}</th>
            <th scope="col" className="pb-1">{words.now}</th>
          </tr>
        </thead>
        <tbody>
          {changed.map(({ what, was, now }) => (
            <tr key={what} className="border-t border-amber-300/60 align-top">
              <th scope="row" className="break-words py-2 pr-2 font-normal text-ink-700">{labels[what]}</th>
              <td className="break-words py-2 pr-3">{show(what, was)}</td>
              <td className="break-words py-2 font-medium">{show(what, now)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function ClientPrefSection({
  placementId,
  clientName,
  current,
  action,
  t,
}: {
  placementId: string;
  clientName: string;
  current: string | null;
  action: (formData: FormData) => Promise<void>;
  t: Dict;
}) {
  // One-tap option buttons (each its own form); the active one is highlighted.
  const opts = Object.entries({ none: t.shiftDetail.clientPrefNone, ...t.shiftDetail.clientPrefs });
  return (
    <section className="mt-8 rounded-lg border border-ink-200 bg-white p-5">
      <h2 className="font-serif text-xl text-ink-900">
        {fill(t.shiftDetail.clientPrefHeading, { client: clientName })}
      </h2>
      <p className="mt-1 text-sm text-ink-700">{t.shiftDetail.clientPrefSubtext}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {opts.map(([key, label]) => {
          const active = (current ?? "none") === key;
          const danger = key === "block";
          return (
            <form action={action} key={key}>
              <input type="hidden" name="placementId" value={placementId} />
              <input type="hidden" name="pref" value={key} />
              <SubmitButton
                busyText={t.common.busy}
                aria-pressed={active}
                className={`inline-flex items-center rounded-full px-4 py-2 text-xs font-medium ${
                  active
                    ? danger
                      ? "bg-burgundy text-white"
                      : "bg-emerald-600 text-white"
                    : "border border-ink-200 bg-white text-ink-700 hover:bg-bg-gray"
                }`}
              >
                {label}
              </SubmitButton>
            </form>
          );
        })}
      </div>
    </section>
  );
}

function ReturnSignalSection({
  placementId,
  current,
  action,
  t,
}: {
  placementId: string;
  current: boolean | null;
  action: (formData: FormData) => Promise<void>;
  t: Dict;
}) {
  return (
    <section className="mt-8 rounded-lg border border-ink-200 bg-white p-5">
      <h2 className="font-serif text-xl text-ink-900">{t.shiftDetail.returnHeading}</h2>
      <p className="mt-1 text-sm text-ink-700">{t.shiftDetail.returnSubtext}</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <form action={action}>
          <input type="hidden" name="placementId" value={placementId} />
          <input type="hidden" name="signal" value="up" />
          <SubmitButton
            busyText={t.common.busy}
            aria-pressed={current === true}
            className={`${PILL} ${
              current === true
                ? "bg-emerald-600 text-white"
                : "border border-emerald-600/40 bg-white text-emerald-700 hover:bg-emerald-50"
            }`}
          >
            {t.shiftDetail.returnYes}
          </SubmitButton>
        </form>
        <form action={action}>
          <input type="hidden" name="placementId" value={placementId} />
          <input type="hidden" name="signal" value="down" />
          <SubmitButton
            busyText={t.common.busy}
            aria-pressed={current === false}
            className={`${PILL} ${
              current === false
                ? "bg-burgundy text-white"
                : "border border-burgundy/40 bg-white text-burgundy hover:bg-burgundy/5"
            }`}
          >
            {t.shiftDetail.returnNo}
          </SubmitButton>
        </form>
      </div>
      {current !== null && (
        <p className="mt-3 text-xs text-ink-500">{t.shiftDetail.returnThanks}</p>
      )}
    </section>
  );
}

function ContactCard({
  name,
  phone,
  mapUrl,
  t,
}: {
  name: string;
  phone: string | null;
  mapUrl: string | null;
  t: Dict;
}) {
  const appHref = whatsAppLink(phone);
  return (
    <div className="mt-8 rounded-lg border border-burgundy/20 bg-burgundy/5 p-5">
      <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
        {t.shiftDetail.contactHeading}
      </p>
      <p className="mt-1 font-serif text-base text-ink-900">{name}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {phone ? (
          <>
            <a
              href={`tel:${phone.replace(/[^+\d]/g, "")}`}
              className={`${PILL} bg-burgundy text-white hover:bg-burgundy-900`}
            >
              {fill(t.shiftDetail.contactCall, { phone })}
            </a>
            {appHref ? (
              <a
                href={appHref}
                target="_blank"
                rel="noopener noreferrer"
                className={`${PILL} border border-burgundy/40 bg-white text-burgundy hover:bg-burgundy/5`}
              >
                {t.shiftDetail.contactWhatsApp}
              </a>
            ) : null}
          </>
        ) : null}
        {mapUrl ? (
          <a
            href={mapUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`${PILL} border border-burgundy/40 bg-white text-burgundy hover:bg-burgundy/5`}
          >
            {t.shiftDetail.contactRoute}
          </a>
        ) : null}
      </div>
    </div>
  );
}
