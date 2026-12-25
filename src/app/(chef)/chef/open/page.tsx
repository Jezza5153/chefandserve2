/**
 * /chef/open — "Open diensten": browse open shifts and raise your hand
 * (CHEF-OPEN, express-interest). Gated by chefOpenShiftsEnabled(). The planner
 * still curates the placement — interest is a signal, not a self-assignment.
 */
import { eq } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";

import { fieldClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { TypedForm } from "@/components/forms/TypedForm";
import { db } from "@/lib/db/client";
import { chefs } from "@/lib/db/schema";
import { meetsLevel } from "@/lib/domain/chef-level";
import { checkPlacements, standsInTheWay } from "@/lib/domain/placement-guard";
import {
  askAboutOpenShift,
  chefOpenShiftsEnabled,
  claimEmergencyShift,
  emergencyClaimEnabled,
  expressInterest,
  listOpenShiftsForChef,
  withdrawInterest,
} from "@/lib/domain/shift-interests";
import { formatDutchRange } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { getI18n } from "@/lib/i18n/server";
import { fill, INTL_TAG } from "@/lib/i18n/locales";
import { type Dict } from "@/lib/i18n/get-dict";
import { lineIn, roleIn } from "@/lib/i18n/in-words";
import { requireAuth } from "@/lib/permissions";

export const metadata = { title: "Open diensten" };
export const dynamic = "force-dynamic";

const LABEL = "font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy";

/** Fit% badge tone — green strong, amber decent, grey weak. */
function fitTone(score: number): string {
  if (score >= 80) return "bg-emerald-50 text-emerald-800 ring-emerald-200";
  if (score >= 60) return "bg-amber-50 text-amber-800 ring-amber-200";
  return "bg-bg-gray text-ink-600 ring-ink-200";
}

/** Urgency label — only shown when the shift starts soon (<24h). */
function urgencyLabel(hoursUntilStart: number, t: Dict): string | null {
  if (hoursUntilStart >= 24) return null;
  if (hoursUntilStart < 2) return t.shifts.urgencyUnder2;
  return fill(t.shifts.urgencyHours, { hours: Math.round(hoursUntilStart) });
}

/** "~12 km" road estimate. */
function formatKm(km: number): string {
  return km < 10 ? `~${km.toFixed(0)} km` : `~${Math.round(km)} km`;
}

async function interestAction(fd: FormData) {
  "use server";
  const session = await requireAuth();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  const shiftId = String(fd.get("shiftId") ?? "");
  if (!chef || !shiftId) return;
  const res = await expressInterest({ chefId: chef.id, shiftId });
  redirect(`/chef/open?${res.ok ? "ok=interested" : `claim=${res.reason}`}`);
}

async function withdrawAction(fd: FormData) {
  "use server";
  const session = await requireAuth();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  const shiftId = String(fd.get("shiftId") ?? "");
  if (!chef || !shiftId) return;
  await withdrawInterest({ chefId: chef.id, shiftId });
  redirect("/chef/open?ok=withdrawn");
}

async function askAction(fd: FormData) {
  "use server";
  const session = await requireAuth();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  const shiftId = String(fd.get("shiftId") ?? "");
  const question = String(fd.get("question") ?? "");
  if (!chef || !shiftId) return;
  const sent =
    question.trim() !== "" &&
    (await askAboutOpenShift({ chefId: chef.id, shiftId, question }).then(
      () => true,
      () => false,
    ));
  redirect(`/chef/open?${sent ? "ok=asked" : "error=ask"}`);
}

async function claimAction(fd: FormData) {
  "use server";
  const session = await requireAuth();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  const shiftId = String(fd.get("shiftId") ?? "");
  if (!chef || !shiftId) return;
  const result = await claimEmergencyShift({ chefId: chef.id, shiftId });
  if (result.ok) {
    // Confirmed — straight to the shift so they see address + contact.
    redirect(`/chef/shifts/${result.placementId}?ok=claimed`);
  }
  // Failed (full/conflict/blocked/…) — back to the list with a reason banner.
  redirect(`/chef/open?claim=${result.reason}`);
}

export default async function ChefOpenShiftsPage({
  searchParams,
}: {
  searchParams: Promise<{ claim?: string; ok?: string; error?: string }>;
}) {
  const session = await requireAuth("/chef/open");
  const { locale, dict: t } = await getI18n();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  const emergencyOn = emergencyClaimEnabled();
  const sp = await searchParams;
  const oneOf = (words: Record<string, string>, key: string | undefined) =>
    key && Object.hasOwn(words, key) ? words[key] : null;
  const done = oneOf(t.shifts.ok, sp.ok);
  const refusal = oneOf(t.shifts.claim, sp.claim) ?? (sp.error === "ask" ? t.shifts.askFailed : null);

  if (!chefOpenShiftsEnabled() || !chef) {
    return (
      <div>
        <p className={LABEL}>{t.shifts.rosterEyebrow}</p>
        <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">{t.shifts.openTitle}</h1>
        <p className="mt-6 rounded-lg border border-ink-200 bg-white p-8 text-center text-sm text-ink-500">
          {t.shifts.openComingSoon}
        </p>
      </div>
    );
  }

  const listed = await listOpenShiftsForChef(chef.id);
  const checked = await checkPlacements(db, listed.map((s) => s.shiftId), [chef.id]);
  const inTheWay = (shiftId: string) => (checked.get(shiftId)?.get(chef.id) ?? []).filter(standsInTheWay);
  const open = listed.filter((s) => inTheWay(s.shiftId).length === 0);
  // Papers close every shift at once. Then "geen open diensten" would keep the reason from the chef.
  const needsPapers = listed.some((s) => inTheWay(s.shiftId).some((f) => f.kind === "papers"));

  return (
    <div>
      <p className={LABEL}>{t.shifts.rosterEyebrow}</p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">{t.shifts.openTitle}</h1>
      <p className="mt-2 text-sm text-ink-600">
        {t.shifts.openIntro}
        {emergencyOn ? t.shifts.openIntroEmergency : ""}
      </p>

      {done ? (
        <p role="status" className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {done}
        </p>
      ) : null}
      {refusal ? (
        <p role="alert" className="mt-4 rounded-lg border border-burgundy/30 bg-burgundy/5 px-4 py-3 text-sm text-burgundy">
          {refusal}
        </p>
      ) : null}

      <div className="mt-6 space-y-3">
        {open.length === 0 ? (
          <p className="rounded-lg border border-ink-200 bg-white p-8 text-center text-sm text-ink-500">
            {needsPapers ? t.shifts.openNeedsPapers : t.shifts.emptyOpen}
          </p>
        ) : (
          open.map((s) => {
            const urgency = urgencyLabel(s.hoursUntilStart, t);
            const claimable =
              s.isEmergency &&
              emergencyOn &&
              (chef.availableForEmergency ?? false) &&
              meetsLevel(chef.vakniveau, s.role);
            return (
              <div
                key={s.shiftId}
                className={`rounded-lg border bg-white p-4 ${claimable ? "border-burgundy/50 ring-1 ring-burgundy/20" : "border-ink-200"}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
                        {roleIn(t, s.role)}
                      </p>
                      {claimable && (
                        <span className="rounded-full bg-burgundy px-2 py-0.5 font-ui text-[10px] font-semibold uppercase tracking-[0.12em] text-white">
                          {t.shifts.emergencyBadge}
                        </span>
                      )}
                      {s.fitScore != null && (
                        <span
                          className={`rounded-full px-2 py-0.5 font-ui text-[10px] font-semibold ring-1 ${fitTone(s.fitScore)}`}
                        >
                          {s.fitScore}{t.shifts.matchLabel}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-sm font-medium text-ink-900">{s.clientName}</p>
                    <p className="mt-0.5 text-xs text-ink-600">
                      {formatDutchRange(s.startsAt, s.endsAt, undefined, INTL_TAG[locale])}
                      {s.city ? ` · ${s.city}` : ""}
                      {s.rateCents ? ` · ${formatEuro(s.rateCents)}${t.shifts.perHour}` : ""}
                    </p>

                    {/* CHEF-PR1 — trust signals */}
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                      {urgency && (
                        <span className="rounded-full bg-burgundy/10 px-2 py-0.5 font-medium text-burgundy">
                          ⏱ {urgency}
                        </span>
                      )}
                      {s.distanceKm != null && (
                        <span className="rounded-full bg-bg-gray px-2 py-0.5 text-ink-700">
                          📍 {formatKm(s.distanceKm)}
                        </span>
                      )}
                      {s.grossCents != null && (
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-800">
                          {fill(t.shifts.grossEstimate, { gross: formatEuro(s.grossCents), hours: s.durationHours })}
                        </span>
                      )}
                    </div>

                    {/* CHEF-PR1 — what's included (real shift flags) */}
                    {(s.mealIncluded || s.parkingAvailable || s.startFlexible) && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-600">
                        {s.mealIncluded && (
                          <span className="rounded-full bg-bg-gray px-2 py-0.5">{t.shifts.mealIncluded}</span>
                        )}
                        {s.parkingAvailable && (
                          <span className="rounded-full bg-bg-gray px-2 py-0.5">{t.shifts.parking}</span>
                        )}
                        {s.startFlexible && (
                          <span className="rounded-full bg-bg-gray px-2 py-0.5">{t.shifts.flexibleStart}</span>
                        )}
                      </div>
                    )}

                    {s.reasons.length > 0 && (
                      <details className="mt-2">
                        <summary className="flex min-h-11 cursor-pointer items-center font-ui text-[11px] font-medium text-burgundy">
                          {t.shifts.whyShift}
                        </summary>
                        <ul className="mt-1.5 flex flex-wrap gap-1">
                          {s.reasons.map((r) => (
                            <li
                              key={r}
                              className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] text-emerald-800"
                            >
                              {lineIn(locale, r)}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}

                    {s.grossCents != null && (
                      <p className="mt-1.5 text-[10px] text-ink-400">{t.shifts.indicatieNote}</p>
                    )}

                    {/* CHEF-PR1 — interesse, maar ik heb een vraag */}
                    <details className="mt-2">
                      <summary className="flex min-h-11 cursor-pointer items-center font-ui text-[11px] font-medium text-ink-600">
                        {t.shifts.questionSummary}
                      </summary>
                      <TypedForm action={askAction} className="mt-1.5 flex flex-col gap-1.5 sm:flex-row">
                        <input type="hidden" name="shiftId" value={s.shiftId} />
                        <input
                          type="text"
                          name="question"
                          required
                          maxLength={500}
                          placeholder={t.shifts.questionPlaceholder}
                          className={fieldClass}
                        />
                        <SubmitButton
                          busyText={t.common.busy}
                          className="shrink-0 rounded-full border border-ink-300 bg-white px-4 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-ink-700 hover:bg-bg-gray"
                        >
                          {t.shifts.sendToMaarten}
                        </SubmitButton>
                      </TypedForm>
                    </details>
                  </div>

                  {claimable ? (
                    <form action={claimAction} className="shrink-0">
                      <input type="hidden" name="shiftId" value={s.shiftId} />
                      <SubmitButton
                        busyText={t.common.busy}
                        className="rounded-full bg-burgundy px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-white hover:bg-burgundy/90"
                      >
                        {t.shifts.acceptNow}
                      </SubmitButton>
                    </form>
                  ) : s.interested ? (
                    <form action={withdrawAction} className="shrink-0">
                      <input type="hidden" name="shiftId" value={s.shiftId} />
                      <SubmitButton
                        busyText={t.common.busy}
                        className="rounded-full border border-burgundy bg-burgundy/10 px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-burgundy"
                      >
                        {t.shifts.withdrawInterest}
                      </SubmitButton>
                    </form>
                  ) : (
                    <form action={interestAction} className="shrink-0">
                      <input type="hidden" name="shiftId" value={s.shiftId} />
                      <SubmitButton
                        busyText={t.common.busy}
                        className="rounded-full bg-burgundy px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-white hover:bg-burgundy/90"
                      >
                        {t.shifts.expressInterest}
                      </SubmitButton>
                    </form>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      <p className="mt-6 text-xs text-ink-500">
        {t.shifts.backToPre}
        <Link href="/chef/shifts" className="text-burgundy hover:underline">
          {t.shifts.backToLink}
        </Link>
        .
      </p>
    </div>
  );
}
