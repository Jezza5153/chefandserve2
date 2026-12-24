/**
 * /chef — daily home for chefs.
 *
 * PR-CHEF-2. Rebuilt around "wat moet ik nu doen?" instead of menu-of-features.
 *
 * Sections (in priority order):
 *   1. VANDAAG       — today's confirmed shift(s) with contact + maps + tel:
 *   2. ACTIE NODIG   — pending proposals + hours to log + rejected hours
 *   3. GELD          — te ontvangen / in controle / afgekeurd
 *   4. KOMENDE       — next 4 confirmed shifts
 *
 * Empty states designed (no gray voids).
 */

import { and, eq, gt, gte, inArray, sql } from "drizzle-orm";
import Link from "next/link";

import { ActionCard, ActionRow } from "@/components/dashboard/ActionCard";
import { db } from "@/lib/db/client";
import {
  chefs,
  clients,
  placements,
  shiftHours,
  shifts,
} from "@/lib/db/schema";
import { formatEuro } from "@/lib/hours-labels";
import {
  amsterdamDayKey,
  daysBetweenKeys,
  formatDutchDay,
  formatDutchTime,
  getDutchDayRange,
} from "@/lib/dutch-time";
import { getChefForecastEarnings } from "@/lib/domain/chef-forecast";
import { addressOnPage, chefToday } from "@/lib/domain/chef-today";
import { missingItems } from "@/lib/domain/missing-items";
import { getProfileCompleteness } from "@/lib/domain/profile-completeness";
import { chefOpenShiftsEnabled, listOpenShiftsForChef } from "@/lib/domain/shift-interests";
import { getChefSummaryForChef } from "@/lib/domain/ratings";
import { getChefWarmStatus } from "@/lib/chef-events";
import { getChefPaymentStatus, getChefVacationEstimate, totalOf } from "@/lib/domain/chef-payments";
import { onsiteContacts } from "@/lib/domain/onsite-contact";
import { chefAnswers } from "@/lib/domain/portal-questions";
import { tierForShift } from "@/lib/cancellation-severity";
import { env } from "@/lib/env";
import { CallOffice } from "@/components/CallOffice";
import { ChefHelp } from "@/components/chef/ChefHelp";
import { QuickQuestions } from "@/components/portal/QuickQuestions";
import type { Dict } from "@/lib/i18n/get-dict";
import { fill, INTL_TAG, type Locale } from "@/lib/i18n/locales";
import { lineIn, roleIn } from "@/lib/i18n/in-words";
import { getI18n } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/permissions";
import { CHEF_AVERAGE_MIN_COUNT } from "@/lib/rating-tags";

import { KeepOnlyCopies } from "./KeepOnlyCopies";

export const metadata = { title: "Dashboard" };

/** What the chef just did on the page of a shift: `?accepted=1`. */
const FLASHES = ["accepted", "declined", "cancelled", "gone"] as const;

export default async function ChefHomePage({
  searchParams,
}: {
  searchParams: Promise<Partial<Record<(typeof FLASHES)[number], string>>>;
}) {
  const session = await requireAuth();
  const { locale, dict: t } = await getI18n();
  if (session.user.kind !== "chef" && !session.user.roles.includes("super_admin")) {
    return <p>{t.hours.accessDenied}</p>;
  }

  const chef = await db.query.chefs.findFirst({
    where: eq(chefs.userId, session.user.id),
  });
  if (!chef) {
    return (
      <div className="rounded-lg border border-amber-300 bg-amber-50 p-6">
        <h1 className="font-serif text-2xl text-ink-900">{t.onboarding.profileMissing}</h1>
        <p className="mt-2 text-sm text-ink-700">{t.common.noChefProfile}</p>
      </div>
    );
  }

  /* ---------------- queries ---------------- */
  const now = new Date();
  const today = getDutchDayRange(now);

  const day = (d: Date, options?: Intl.DateTimeFormatOptions) => formatDutchDay(d, options, INTL_TAG[locale]);
  const completeness = getProfileCompleteness({
    vakniveau: chef.vakniveau,
    city: chef.city,
    segments: chef.segments,
    yearsExperience: chef.yearsExperience,
    hourlyRateMinCents: chef.hourlyRateMinCents,
    hourlyRateMaxCents: chef.hourlyRateMaxCents,
    email: chef.email,
    phone: chef.phone,
    specialties: chef.specialties,
    languages: chef.languages,
    postcode: chef.postcode,
    transportMode: chef.transportMode,
    preferences: chef.preferences,
  });
  const openShiftsOn = chefOpenShiftsEnabled();

  // Side by side: every query is a trip to the database, and none here needs the answer of another.
  const [
    { todayShifts, contacts },
    mine,
    pendingProposals,
    hoursToLog,
    hoursRejected,
    { buckets, toReceive },
    upcoming,
    forecast,
    missing,
    openCount,
    rating,
    warm,
    vacation,
    [doneRow],
    answers,
    query,
  ] = await Promise.all([
    chefToday(chef.id, now).then(async (rows) => ({
      todayShifts: rows,
      contacts: await onsiteContacts(rows.map(({ p }) => p.id)),
    })),
    // What the phone may still hold a copy of.
    db
      .select({ id: placements.id })
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .where(
        and(
          eq(placements.chefId, chef.id),
          inArray(placements.status, ["proposed", "accepted", "confirmed"]),
          gt(shifts.endsAt, today.startUtc),
        ),
      ),
    // Pending proposals
    db
      .select({ p: placements, s: shifts, clientName: clients.companyName })
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .innerJoin(clients, eq(clients.id, shifts.clientId))
      .where(and(eq(placements.chefId, chef.id), eq(placements.status, "proposed")))
      .orderBy(shifts.startsAt),
    // Hours to log
    db
      .select({ h: shiftHours, s: shifts, clientName: clients.companyName })
      .from(shiftHours)
      .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
      .innerJoin(clients, eq(clients.id, shiftHours.clientId))
      .where(and(eq(shiftHours.chefId, chef.id), eq(shiftHours.status, "draft")))
      .orderBy(shifts.startsAt),
    // Hours rejected (need attention)
    db
      .select({ h: shiftHours, s: shifts, clientName: clients.companyName })
      .from(shiftHours)
      .innerJoin(shifts, eq(shifts.id, shiftHours.shiftId))
      .innerJoin(clients, eq(clients.id, shiftHours.clientId))
      .where(
        and(
          eq(shiftHours.chefId, chef.id),
          inArray(shiftHours.status, ["client_rejected", "admin_rejected"]),
        ),
      )
      .orderBy(shifts.startsAt),
    getChefPaymentStatus(chef.id),
    // Next 4 confirmed shifts (incl. today)
    db
      .select({ p: placements, s: shifts, clientName: clients.companyName })
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .innerJoin(clients, eq(clients.id, shifts.clientId))
      .where(
        and(
          eq(placements.chefId, chef.id),
          inArray(placements.status, ["accepted", "confirmed"]),
          gte(shifts.startsAt, today.startUtc),
        ),
      )
      .orderBy(shifts.startsAt)
      .limit(5),
    getChefForecastEarnings(chef.id),
    missingItems(completeness, chef),
    openShiftsOn ? listOpenShiftsForChef(chef.id).then((open) => open.length) : 0,
    // Mijn cijfers — afgerond + beoordeling (average only from CHEF_AVERAGE_MIN_COUNT ratings).
    getChefSummaryForChef(chef.id),
    getChefWarmStatus(chef.id),
    // A freelancer gets no holiday pay from us.
    chef.employmentType === "zzp" ? null : getChefVacationEstimate(chef.id),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(placements)
      .where(and(eq(placements.chefId, chef.id), eq(placements.status, "completed"))),
    env.PORTAL_QUESTIONS_ENABLED === "true" ? chefAnswers({ chefId: chef.id, now, locale }) : null,
    searchParams,
  ]);
  const inCheck = totalOf(buckets, "awaiting_client", "awaiting_office");
  const refused = totalOf(buckets, "rejected");
  // Next shift countdown (anything within 14 days)
  const nextShift = upcoming.find(
    (u) => u.s.startsAt > now && daysBetweenKeys(today.startKey, amsterdamDayKey(u.s.startsAt)) <= 14,
  );
  const toFillIn = missing.pages.flatMap((p) => p.labels);
  const doneCount = Number(doneRow?.n ?? 0);
  const flash = FLASHES.find((name) => query[name]);

  /* ---------------- render ---------------- */
  return (
    <div>
      <KeepOnlyCopies placementIds={mine.map((p) => p.id)} />
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        {greeting(now, t)}
      </p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">
        {fill(t.today.hello, { name: chef.fullName.split(" ")[0]! })}
      </h1>
      {flash ? (
        <p
          role={flash === "gone" ? "alert" : "status"}
          className="mt-4 rounded-lg border border-ink-200 bg-white p-4 text-sm text-ink-900"
        >
          {t.today.flash[flash]}
        </p>
      ) : null}

      {/* CHEF-PR0/6: warm trust status — encouraging, never a numeric score */}
      {warm.labels.length > 0 ? (
        <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50/60 p-4">
          {warm.headline ? (
            <p className="font-serif text-base text-emerald-900">{lineIn(locale, warm.headline)}</p>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-1.5">
            {warm.labels.map((l) => (
              <span
                key={l}
                className="rounded-full border border-emerald-200 bg-white px-2.5 py-1 text-xs text-emerald-800"
              >
                {lineIn(locale, l)}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {/* ONBOARDING — finish your data so we can plan + pay you */}
      {chef.onboardingStatus !== "submitted" ? (
        <Link
          href="/chef/onboarding"
          className="mt-6 flex items-center justify-between gap-3 rounded-lg border-2 border-burgundy/40 bg-burgundy/5 p-5 hover:bg-burgundy/10"
        >
          <div className="min-w-0">
            <p className="font-serif text-lg text-ink-900">
              {t.today.onboardingTitle}
            </p>
            <p className="mt-0.5 text-sm text-ink-700">{t.today.onboardingBody}</p>
          </div>
          <span className="shrink-0 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy">
            {t.today.start}
          </span>
        </Link>
      ) : toFillIn.length > 0 ? (
        /* CHEF-PR0/PR6 (R2#24): practical "why so few shifts" blockers — not a % */
        <Link
          href="/chef/profile/compleet"
          className="mt-6 flex items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-5 hover:bg-amber-100/60"
        >
          <div className="min-w-0">
            <p className="font-serif text-lg text-ink-900">{t.today.fewShiftsTitle}</p>
            <p className="mt-0.5 text-sm text-ink-700">
              {t.today.fewShiftsPre} <strong>{toFillIn.slice(0, 3).map((l) => lineIn(locale, l)).join(" · ")}</strong>
              {t.today.fewShiftsPost}
            </p>
          </div>
          <span className="shrink-0 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy">
            {t.today.fillIn}
          </span>
        </Link>
      ) : null}

      {/* COCKPIT — forecast · profiel · open diensten (compact KPI tiles) */}
      <div className="mt-6 flex gap-3">
        <Link
          href="/chef/earnings"
          className="min-w-0 flex-1 rounded-lg border border-ink-200 bg-white p-4 hover:border-burgundy/40"
        >
          <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">{t.today.expected}</p>
          <p className="mt-1 truncate text-xl font-semibold text-ink-900">
            {forecast.totalShifts > 0
              ? `${forecast.hasRange ? `${t.today.from} ` : ""}${formatEuro(forecast.totalMinCents)}`
              : "—"}
          </p>
          <p className="truncate text-xs text-ink-500">
            {forecast.totalShifts > 0
              ? `${forecast.totalShifts} ${unit(forecast.totalShifts, t)} · ${forecast.daysAhead}d`
              : t.today.notPlanned}
          </p>
        </Link>
        <Link
          href="/chef/profile/compleet"
          className="min-w-0 flex-1 rounded-lg border border-ink-200 bg-white p-4 hover:border-burgundy/40"
        >
          <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">{t.nav.profile}</p>
          <p className="mt-1 text-xl font-semibold text-ink-900">{completeness.score}%</p>
          <p className="truncate text-xs text-ink-500">
            {completeness.score >= 80 ? t.today.complete : t.today.makeComplete}
          </p>
        </Link>
        {openShiftsOn ? (
          <Link
            href="/chef/open"
            className="min-w-0 flex-1 rounded-lg border border-ink-200 bg-white p-4 hover:border-burgundy/40"
          >
            <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">{t.nav.open}</p>
            <p className="mt-1 text-xl font-semibold text-ink-900">{openCount}</p>
            <p className="truncate text-xs text-ink-500">
              {openCount > 0 ? t.today.signUp : t.today.noneNow}
            </p>
          </Link>
        ) : null}
      </div>

      {/* VANDAAG */}
      {todayShifts.length > 0 && (
        <section className="mt-8">
          <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            {t.nav.today}
          </h2>
          <ul className="mt-3 space-y-3">
            {todayShifts.map((row) => ({ ...row, contact: contacts.get(row.p.id), address: addressOnPage(row.address, t.calendar.noAddressYet) })).map(({ p, s, clientName, address, contact }) => (
              <li
                key={p.id}
                className="rounded-lg border-2 border-burgundy/40 bg-burgundy/5 p-5"
              >
                {/* The buttons stay outside this link: a tap on "bel" must not open the page. */}
                <Link href={`/chef/shifts/${p.id}`} className="block">
                  <h3 className="font-serif text-xl text-ink-900 underline decoration-burgundy/40 underline-offset-4">
                    {clientName}
                  </h3>
                  <p className="mt-1 text-sm text-ink-700">
                    {formatDutchTime(s.startsAt)} – {formatDutchTime(s.endsAt)} · {roleIn(t, s.roleNeeded)}
                  </p>
                  {address.text ? <p className="mt-1 break-words text-sm text-ink-700">{address.text}</p> : null}
                </Link>
                {contact?.name ? (
                  <p className="mt-1 break-words text-sm text-ink-700">
                    {fill(t.shiftDetail.askFor, { name: contact.name })}
                  </p>
                ) : null}
                {p.status === "accepted" ? (
                  <p className="mt-2 text-sm text-ink-900">{t.today.notConfirmed}</p>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  {contact?.phone ? (
                    <a
                      href={`tel:${contact.phone.replace(/[^+\d]/g, "")}`}
                      className="inline-flex min-h-11 items-center rounded-full bg-burgundy px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.12em] text-white hover:bg-burgundy-900"
                    >
                      {t.today.callClient}
                    </a>
                  ) : null}
                  {address.map ? (
                    <a
                      href={address.map}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 items-center rounded-full border border-burgundy/40 bg-white px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.12em] text-burgundy hover:bg-burgundy/5"
                    >
                      {t.shiftDetail.contactRoute}
                    </a>
                  ) : null}
                </div>
                {s.endsAt > now ? <CannotCome placementId={p.id} startsAt={s.startsAt} locale={locale} t={t} /> : null}
              </li>
            ))}
          </ul>
        </section>
      )}

      {answers ? <QuickQuestions answers={answers} locale={locale} /> : null}

      {/* ACTIE NODIG */}
      <section className="mt-10">
        <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
          {t.hours.actionNeeded}
        </h2>
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
          {pendingProposals.length > 0 ? (
            <ActionCard
              icon="⏰"
              title={counted(t.today.proposals, pendingProposals.length)}
              tone="urgent"
            >
              {pendingProposals.slice(0, 3).map(({ p, s, clientName }) => (
                <ActionRow
                  key={p.id}
                  label={`${clientName} · ${roleIn(t, s.roleNeeded)}`}
                  meta={day(s.startsAt)}
                  href={`/chef/shifts/${p.id}`}
                  cta={t.profile.view}
                />
              ))}
            </ActionCard>
          ) : null}

          {hoursToLog.length > 0 ? (
            <ActionCard
              icon="📝"
              title={counted(t.today.toFillIn, hoursToLog.length)}
              tone="urgent"
            >
              {hoursToLog.slice(0, 3).map(({ h, s, clientName }) => (
                <ActionRow
                  key={h.id}
                  label={`${clientName} · ${roleIn(t, s.roleNeeded)}`}
                  meta={day(s.startsAt)}
                  href={`/chef/hours/${h.placementId}`}
                  cta={t.hours.buttonFill}
                />
              ))}
              {hoursToLog.length > 3 ? (
                <p className="px-2 pt-2 text-xs text-ink-500">
                  {fill(t.earnings.andMore, { n: hoursToLog.length - 3 })}
                </p>
              ) : null}
            </ActionCard>
          ) : null}

          {hoursRejected.length > 0 ? (
            <ActionCard
              icon="⚠️"
              title={counted(t.today.sentBack, hoursRejected.length)}
              tone="critical"
            >
              {hoursRejected.slice(0, 3).map(({ h, s, clientName }) => (
                <ActionRow
                  key={h.id}
                  label={`${clientName} · ${roleIn(t, s.roleNeeded)}`}
                  meta={day(s.startsAt)}
                  href={`/chef/hours/${h.placementId}`}
                  cta={t.hours.buttonEdit}
                />
              ))}
            </ActionCard>
          ) : null}

          {pendingProposals.length === 0 && hoursToLog.length === 0 && hoursRejected.length === 0 ? (
            <ActionCard icon="✓" title={t.today.nothingToDo} tone="success">
              <p className="px-2 text-sm text-ink-700">{t.today.allDone}</p>
            </ActionCard>
          ) : null}
        </div>
      </section>

      {/* GELD */}
      <section className="mt-10">
        <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">{t.nav.money}</h2>
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          <MoneyStat
            t={t}
            tone="primary"
            label={t.payments.toReceive}
            sum={toReceive}
            note={
              buckets.some((b) => b.stage === "approved")
                ? `${t.payments.stages.approved.label}. ${t.payments.step[chef.employmentType ?? "payroll"]}`
                : t.payments.nothingApproved
            }
          >
            {toReceive.earlier ? (
              <Link
                href="/chef/earnings"
                className="mt-1 inline-flex min-h-11 items-center text-sm text-burgundy underline underline-offset-4"
              >
                {t.payments.earlier}
              </Link>
            ) : null}
          </MoneyStat>
          <MoneyStat t={t} label={t.payments.inCheck} sum={inCheck} note={t.payments.inCheckNote} />
          <MoneyStat
            t={t}
            tone={hoursRejected.length > 0 ? "danger" : "neutral"}
            label={t.payments.sentBack}
            sum={refused}
            note={hoursRejected.length > 0 ? t.payments.sentBackNote : t.payments.nothingSentBack}
          />
        </div>
        <p className="mt-2 text-xs text-ink-500">{t.payments.bothAgree}</p>
      </section>

      {/* Next shift countdown, once there is nothing left to work today */}
      {nextShift && todayShifts.every(({ s }) => s.endsAt <= now) ? (
        <section className="mt-10">
          <div className="rounded-lg border border-burgundy/30 bg-burgundy/5 p-5">
            <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
              {t.today.nextShift}
            </p>
            <p className="mt-2 font-serif text-xl text-ink-900">
              {nextShift.clientName} · {roleIn(t, nextShift.s.roleNeeded)}
            </p>
            <p className="mt-1 text-sm text-ink-700">
              {countdownLabel(nextShift.s.startsAt, now, t)} ·{" "}
              {day(nextShift.s.startsAt, { weekday: "long", day: "numeric", month: "long" })}
            </p>
            <CannotCome placementId={nextShift.p.id} startsAt={nextShift.s.startsAt} locale={locale} t={t} />
          </div>
        </section>
      ) : null}

      {/* KOMENDE */}
      <section className="mt-10">
        <div className="flex items-baseline justify-between">
          <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            {t.today.upcoming} ({upcoming.length})
          </h2>
          <Link
            href="/chef/shifts"
            className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
          >
            {t.today.allShifts}
          </Link>
        </div>
        {upcoming.length === 0 ? (
          <p className="mt-3 rounded-lg border border-ink-200 bg-white p-6 text-center text-sm text-ink-500">
            {t.today.noUpcoming}
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {upcoming.map(({ p, s, clientName }) => (
              <li
                key={p.id}
                className="rounded border border-ink-200 bg-white p-4"
              >
                <Link href={`/chef/shifts/${p.id}`} className="block">
                  <p className="font-serif text-base text-ink-900 hover:text-burgundy">
                    {clientName} · {roleIn(t, s.roleNeeded)}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-500">
                    {day(s.startsAt)} · {formatDutchTime(s.startsAt)} – {formatDutchTime(s.endsAt)}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* MIJN CIJFERS — trots/prestatie (afgerond + beoordeling) */}
      <section className="mt-10">
        <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">{t.today.myNumbers}</h2>
        <div className="mt-3 flex gap-3">
          <div className="min-w-0 flex-1 break-words rounded-lg border border-ink-200 bg-white p-4">
            <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">{t.shifts.status.completed}</p>
            <p className="mt-1 text-2xl font-semibold text-ink-900">{doneCount}</p>
            <p className="text-xs text-ink-500">{unit(doneCount, t)}</p>
          </div>
          <div className="min-w-0 flex-1 break-words rounded-lg border border-ink-200 bg-white p-4">
            <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">{t.today.rating}</p>
            {rating.hasFeedback && rating.averageRating != null ? (
              <>
                <p className="mt-1 text-2xl font-semibold text-ink-900">
                  {rating.averageRating.toFixed(1)}★
                </p>
                <p className="text-xs text-ink-500">{fill(t.today.ratings, { n: rating.ratingCount })}</p>
              </>
            ) : (
              <>
                <p className="mt-1 text-2xl font-semibold text-ink-400">—</p>
                <p className="text-xs text-ink-500">{fill(t.today.ratingsFrom, { n: CHEF_AVERAGE_MIN_COUNT })}</p>
              </>
            )}
          </div>
        </div>
      </section>

      {/* CHEF-PR9: vakantiegeld tile (estimate) — tap to request payout */}
      {vacation && vacation.basisCents > 0 ? (
        <section className="mt-6">
          <Link
            href="/chef/declaraties"
            className="flex items-center justify-between gap-3 rounded-lg border border-ink-200 bg-white p-4 hover:border-burgundy/40"
          >
            <div>
              <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
                {t.earnings.vacationTitle}
              </p>
              <p className="mt-1 text-2xl font-semibold text-ink-900">
                {formatEuro(vacation.accruedCents)}
              </p>
              <p className="text-xs text-ink-500">{t.today.vacationNote}</p>
            </div>
            <span className="shrink-0 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy">
              {t.today.payOut}
            </span>
          </Link>
        </section>
      ) : null}

      {/* CHEF-PR7: contextual Help / FAQ — the repeat questions, calling the office one tap away */}
      <ChefHelp />
    </div>
  );
}

/* ------------------- helpers ------------------- */

function greeting(now: Date, t: Dict): string {
  const h = Number(formatDutchTime(now).slice(0, 2));
  return h < 12 ? t.today.morning : h < 18 ? t.today.afternoon : t.today.evening;
}

const unit = (n: number, t: Dict) => (n === 1 ? t.common.shift : t.common.shifts);
const counted = (words: { one: string; many: string }, n: number) => fill(n === 1 ? words.one : words.many, { n });

function countdownLabel(startsAt: Date, now: Date, t: Dict): string {
  const hours = Math.floor((startsAt.getTime() - now.getTime()) / 3_600_000);
  if (hours < 24) return fill(t.today.inHours, { n: hours });
  const days = daysBetweenKeys(amsterdamDayKey(now), amsterdamDayKey(startsAt));
  return days === 1 ? t.today.tomorrow : fill(t.today.inDays, { n: days });
}

/** The way out of a shift. When it starts within a day the office comes first: then a form alone is too slow. */
function CannotCome({ placementId, startsAt, locale, t }: { placementId: string; startsAt: Date; locale: Locale; t: Dict }) {
  const { button, soon, late, cancel } = t.today.cantCome;
  const link = "min-h-11 items-center text-sm text-burgundy underline underline-offset-4";
  const href = `/chef/shifts/${placementId}#afzeggen`;
  if (tierForShift(startsAt) !== "urgent") {
    return (
      <Link href={href} className={`mt-2 inline-flex ${link}`}>
        {button}
      </Link>
    );
  }
  return (
    <details className="mt-2">
      <summary className={`flex cursor-pointer ${link}`}>{button}</summary>
      <p className="mt-1 text-sm text-ink-900">
        {soon} <CallOffice locale={locale} />
      </p>
      <p className="mt-2 text-sm text-ink-700">{late}</p>
      <Link href={href} className={`inline-flex ${link}`}>
        {cancel}
      </Link>
    </details>
  );
}

function MoneyStat({
  label,
  sum: { amountCents, unknown },
  note,
  tone = "neutral",
  t,
  children,
}: {
  label: string;
  /** Without a rate there is no amount: then it says so, and is not zero. */
  sum: { amountCents: number; unknown: number };
  note: string;
  tone?: "primary" | "neutral" | "danger";
  t: Dict;
  children?: React.ReactNode;
}) {
  const box =
    tone === "primary"
      ? "border-burgundy/30 bg-burgundy/5"
      : tone === "danger"
        ? "border-red-200 bg-red-50/50"
        : "border-ink-200 bg-white";
  const num =
    tone === "primary"
      ? "text-burgundy"
      : tone === "danger"
        ? "text-red-700"
        : "text-ink-900";
  return (
    <div className={`rounded-lg border p-4 ${box}`}>
      <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
        {label}
      </p>
      <p className={`mt-1 break-words font-serif text-2xl tabular-nums ${num}`}>
        {unknown > 0 && amountCents === 0 ? t.payments.notKnown : formatEuro(amountCents)}
      </p>
      {unknown > 0 ? <p className="mt-1 text-sm text-ink-900">{counted(t.payments.unknown, unknown)}</p> : null}
      {amountCents < 0 ? (
        <p className="mt-1 text-sm text-ink-900">{t.payments.tooMuch}</p>
      ) : (
        <p className="mt-1 text-xs text-ink-600">{note}</p>
      )}
      {children}
    </div>
  );
}
