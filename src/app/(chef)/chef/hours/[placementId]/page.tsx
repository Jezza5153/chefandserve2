/**
 * /chef/hours/[placementId] — the chef hours form.
 *
 * PR-CHEF-1. The "stupid-simple mobile form" from the plan:
 *   - Prefilled with scheduled start/end
 *   - Quick-pick break buttons (Geen / 15 / 30 / Anders)
 *   - Live total worked time + verwachte vergoeding (client-side calc)
 *   - One Submit button. After submit → klant gets email + sees in their portal.
 *
 * Hours that nobody sent yet can also go in one tap, "Precies volgens planning": then the chef only
 * says how long the break was. Both forms send with `submitHours` of `src/lib/domain/hours.ts`.
 */

import { and, eq } from "drizzle-orm";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { AsPlannedForm, PLANNED_BREAKS } from "./AsPlannedForm";
import { HoursForm } from "./HoursForm";
import { readWorkedTime } from "./worked-time";
import { CallOffice } from "@/components/CallOffice";
import { fieldClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { TypedForm } from "@/components/forms/TypedForm";
import { db } from "@/lib/db/client";
import {
  chefs,
  clients,
  shiftHourReviews,
  shiftHours,
  shifts,
} from "@/lib/db/schema";
import { submitClockOutReview } from "@/lib/domain/clock-out-review";
import { submitHours as sendHours } from "@/lib/domain/hours";
import { approvedAmountsOf, correctedHoursOf } from "@/lib/domain/hours-corrections";
import { dutchInputValue, formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { goTo } from "@/lib/go-to";
import { formatEuro } from "@/lib/hours-labels";
import { getI18n } from "@/lib/i18n/server";
import { fill, INTL_TAG } from "@/lib/i18n/locales";
import { workedIn } from "@/lib/i18n/in-words";
import { requireAuth } from "@/lib/permissions";

export const metadata = { title: "Uren indienen", robots: { index: false } };
export const dynamic = "force-dynamic";

/** The hours of the chef who is logged in for the shift on the form. Without those there is no form. */
async function hoursOnForm(formData: FormData) {
  const session = await requireAuth();
  const placementId = String(formData.get("placementId") ?? "");
  if (!placementId) goTo("/chef/hours");
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  if (!chef) goTo("/chef");
  const [row] = await db
    .select({
      startedAt: shiftHours.startedAt,
      endedAt: shiftHours.endedAt,
      chefNotes: shiftHours.chefNotes,
      shiftStart: shifts.startsAt,
      shiftEnd: shifts.endsAt,
    })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .where(and(eq(shiftHours.placementId, placementId), eq(shiftHours.chefId, chef.id)))
    .limit(1);
  if (!row) goTo("/chef/hours");
  return { ...row, chefUserId: session.user.id, placementId };
}

async function submitHours(formData: FormData) {
  "use server";
  const { chefUserId, placementId, ...existing } = await hoursOnForm(formData);
  const start = String(formData.get("startedAt") ?? "");
  const end = String(formData.get("endedAt") ?? "");
  const breakMinutes = Math.max(0, Math.min(480, Number(formData.get("breakMinutes")) || 0));
  const back = (error: string) =>
    goTo(`/chef/hours/${placementId}?${new URLSearchParams({ error, start, end })}`);

  const typed = readWorkedTime(start, end, breakMinutes, existing);
  if (!typed.ok) return back(typed.error);
  const sent = await sendHours({
    chefUserId,
    placementId,
    startedAt: typed.startedAt,
    endedAt: typed.endedAt,
    breakMinutes,
    notes: String(formData.get("chefNotes") ?? ""),
  });
  if (!sent.ok) return back(sent.reason);
  goTo("/chef/hours?ok=submitted");
}

/** The planned times come from the shift, not from the form. The break is the one thing the chef says. */
async function submitAsPlanned(_previous: string | null, formData: FormData): Promise<null> {
  "use server";
  const { chefUserId, placementId, shiftStart, shiftEnd, chefNotes } = await hoursOnForm(formData);
  const breakMinutes = PLANNED_BREAKS.find((minutes) => String(minutes) === formData.get("breakMinutes"));
  const back = (error: string) => goTo(`/chef/hours/${placementId}?error=${error}&planned=1`);
  if (breakMinutes === undefined) return back("no-break");
  const sent = await sendHours({
    chefUserId,
    placementId,
    startedAt: shiftStart,
    endedAt: shiftEnd,
    breakMinutes,
    notes: chefNotes,
  });
  if (!sent.ok) return back(sent.reason);
  goTo("/chef/hours?ok=submitted");
}

/** CHEF-PR4: capture the 6-question clock-out review (post-shift). */
async function submitReview(formData: FormData) {
  "use server";
  const session = await requireAuth();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  const placementId = String(formData.get("placementId") ?? "");
  if (!chef || !placementId) return;
  const tri = (k: string): boolean | null => {
    const v = String(formData.get(k) ?? "");
    return v === "ja" ? true : v === "nee" ? false : null;
  };
  const saved = await submitClockOutReview({
    chefId: chef.id,
    placementId,
    answers: {
      workedPlannedRole: tri("workedPlannedRole"),
      workedExtraHours: tri("workedExtraHours"),
      gotBreak: tri("gotBreak"),
      asDescribed: tri("asDescribed"),
      issueNote: String(formData.get("issueNote") ?? ""),
      wouldReturn: tri("wouldReturn"),
    },
  });
  goTo(`/chef/hours/${placementId}?${saved.ok ? "ok=review" : "error=review"}`);
}

export default async function ChefHoursFormPage({
  params,
  searchParams,
}: {
  params: Promise<{ placementId: string }>;
  searchParams: Promise<{ error?: string; ok?: string; start?: string; end?: string; planned?: string }>;
}) {
  const session = await requireAuth();
  const { locale, dict: t } = await getI18n();
  const { placementId } = await params;
  const sp = await searchParams;

  const chef = await db.query.chefs.findFirst({
    where: eq(chefs.userId, session.user.id),
  });
  if (!chef) redirect("/chef");

  const [row] = await db
    .select({
      h: shiftHours,
      shift: shifts,
      clientName: clients.companyName,
    })
    .from(shiftHours)
    .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
    .innerJoin(clients, eq(clients.id, shiftHours.clientId))
    .where(eq(shiftHours.placementId, placementId))
    .limit(1);

  if (!row) notFound();
  if (row.h.chefId !== chef.id) notFound();

  const isEditable = ["draft", "client_rejected", "admin_rejected"].includes(
    row.h.status,
  );

  // CHEF-PR4: the clock-out review is offered once the hours are in (not a draft).
  const reviewable = ["submitted", "client_signed", "admin_approved", "exported"].includes(
    row.h.status,
  );
  const [existingReview] = reviewable
    ? await db
        .select({ id: shiftHourReviews.id })
        .from(shiftHourReviews)
        .where(eq(shiftHourReviews.placementId, placementId))
        .limit(1)
    : [];

  const errorMsg =
    sp.error === "bad-times"
      ? t.hours.errBadTimes
      : sp.error === "break-too-long"
        ? t.hours.errBreakTooLong
        : sp.error === "stale"
          ? t.hours.errStale
          : sp.error === "not-ended"
            ? t.hours.errNotEnded
            : sp.error === "no-break"
              ? t.hours.errNoBreak
              : sp.error === "review"
                ? t.hours.errReview
                : null;
  const asPlanned = row.h.status === "draft" && row.shift.endsAt <= new Date();
  const errorAsPlanned = asPlanned && sp.planned ? errorMsg : null;

  // How the hours stand. A draft holds the planned times: nobody worked those yet.
  const corrected = (await correctedHoursOf([row.h.id], "chefCents")).get(row.h.id);
  const worked = corrected ?? row.h;
  const pay = corrected
    ? formatEuro(corrected.chefCents)
    : row.h.chefRateCents
      ? formatEuro((await approvedAmountsOf([row.h.id])).get(row.h.id)!.chefCents)
      : t.hours.rateUnknown;

  return (
    <div>
      <div className="mb-4">
        <Link
          href="/chef/hours"
          className="inline-flex min-h-11 items-center font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
        >
          {t.hours.backLink}
        </Link>
      </div>

      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        {row.clientName}
      </p>
      <h1 className="mt-2 font-serif text-2xl text-ink-900 md:text-3xl">
        {isEditable ? t.hours.detailTitle : t.hours.detailTitleDone}
      </h1>
      <p className="mt-2 text-sm text-ink-700">
        {formatDutchDay(
          row.shift.startsAt,
          { weekday: "long", day: "numeric", month: "long" },
          INTL_TAG[locale],
        )}
      </p>
      <p className="mt-1 text-sm text-ink-500">
        {t.hours.scheduledLabel} {formatDutchTime(row.shift.startsAt)} – {formatDutchTime(row.shift.endsAt)}
      </p>

      {/* Rejection callout */}
      {row.h.status === "client_rejected" && row.h.clientNotes ? (
        <div className="mt-6 rounded-lg border-l-4 border-burgundy bg-burgundy/5 p-4">
          <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            {t.hours.clientRejectedHeading}
          </p>
          <p className="mt-2 text-sm italic text-ink-900">
            &ldquo;{row.h.clientNotes}&rdquo;
          </p>
          <p className="mt-2 text-xs text-ink-700">{t.hours.rejectedPrompt}</p>
        </div>
      ) : null}
      {row.h.status === "admin_rejected" && row.h.adminNotes ? (
        <div className="mt-6 rounded-lg border-l-4 border-burgundy bg-burgundy/5 p-4">
          <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            {t.hours.adminRejectedHeading}
          </p>
          <p className="mt-2 text-sm italic text-ink-900">
            &ldquo;{row.h.adminNotes}&rdquo;
          </p>
          <p className="mt-2 text-xs text-ink-700">{t.hours.rejectedPrompt}</p>
        </div>
      ) : null}

      {!isEditable ? (
        <>
          {errorMsg ? (
            <p role="alert" className="mt-6 rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
              {errorMsg}
            </p>
          ) : null}
          {corrected ? (
            <div className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-ink-900">
              <h2 className="font-serif text-lg">{t.hours.corrected.heading}</h2>
              <p className="mt-1">
                {t.hours.corrected.body} <CallOffice locale={locale} />
              </p>
            </div>
          ) : null}
          <div className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
            <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
              {t.hours.statusHeading}
            </p>
            <p className="mt-2 text-sm text-ink-900">{t.hours.statusWords[row.h.status]}</p>
            <p className="mt-2 text-sm text-ink-700">
              {t.hours.nextStep[row.h.status]}
            </p>
            {row.h.status === "void" ? null : (
              <>
                <p className="mt-4 text-sm text-ink-900">
                  {t.hours.worked}{" "}
                  {worked.workedMinutes === 0
                    ? t.hours.workedNone
                    : fill(t.hours.workedValue, {
                        start: formatDutchTime(worked.startedAt),
                        end: formatDutchTime(worked.endedAt),
                        break: worked.breakMinutes,
                        total: workedIn(t, worked.workedMinutes),
                      })}
                </p>
                <p className="mt-1 text-sm text-ink-900">
                  {t.hours.pay} {pay}
                </p>
              </>
            )}
          </div>
        </>
      ) : (
        <>
          {asPlanned ? (
            <AsPlannedForm
              t={t}
              placementId={placementId}
              start={row.shift.startsAt}
              end={row.shift.endsAt}
              action={submitAsPlanned}
              errorMsg={errorAsPlanned}
            />
          ) : null}
          <HoursForm
            placementId={placementId}
            defaultStart={sp.start ?? dutchInputValue(row.h.startedAt)}
            defaultEnd={sp.end ?? dutchInputValue(row.h.endedAt)}
            was={{ startedAt: row.h.startedAt, endedAt: row.h.endedAt }}
            defaultBreakMinutes={row.h.breakMinutes}
            defaultNotes={row.h.chefNotes ?? ""}
            chefRateCents={row.h.chefRateCents}
            submitAction={submitHours}
            errorMsg={errorAsPlanned ? null : errorMsg}
          />
        </>
      )}

      {/* CHEF-PR4: clock-out review — offered once the hours are in */}
      {reviewable &&
        (existingReview || sp.ok === "review" ? (
          <p role="status" className="mt-8 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
            {t.hours.reviewThanks}
          </p>
        ) : (
          <section className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
            <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
              {t.hours.reviewHeading}
            </p>
            <p className="mt-1 text-xs text-ink-500">{t.hours.reviewSubtext}</p>
            <TypedForm action={submitReview} className="mt-4 space-y-4">
              <input type="hidden" name="placementId" value={placementId} />
              {(
                [
                  ["workedPlannedRole", t.hours.reviewQ1],
                  ["workedExtraHours", t.hours.reviewQ2],
                  ["gotBreak", t.hours.reviewQ3],
                  ["asDescribed", t.hours.reviewQ4],
                  ["wouldReturn", t.hours.reviewQ5],
                ] as [string, string][]
              ).map(([key, q]) => (
                <fieldset key={key} className="flex flex-wrap items-center justify-between gap-2">
                  <legend className="text-sm text-ink-800">{q}</legend>
                  <div className="flex gap-1.5">
                    {["ja", "nee"].map((v) => (
                      <label
                        key={v}
                        className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-full border border-ink-200 px-4 text-sm text-ink-700 has-[:checked]:border-burgundy has-[:checked]:bg-burgundy has-[:checked]:text-white"
                      >
                        <input type="radio" name={key} value={v} className="sr-only" />
                        {v === "ja" ? t.hours.reviewYes : t.hours.reviewNo}
                      </label>
                    ))}
                  </div>
                </fieldset>
              ))}
              <label className="block">
                <span className="text-sm text-ink-800">{t.hours.reviewIssueLabel}</span>
                <textarea
                  name="issueNote"
                  rows={2}
                  maxLength={1000}
                  placeholder={t.hours.reviewIssuePlaceholder}
                  className={`${fieldClass} mt-1`}
                />
              </label>
              <SubmitButton
                busyText={t.common.busy}
                className="rounded-full bg-burgundy px-5 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.15em] text-white hover:bg-burgundy/90"
              >
                {t.hours.reviewSubmit}
              </SubmitButton>
            </TypedForm>
          </section>
        ))}
    </div>
  );
}
