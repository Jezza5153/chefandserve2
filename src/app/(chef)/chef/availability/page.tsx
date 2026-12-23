/**
 * /chef/availability — heartbeat-simple availability + preferred-work (CHEF-PR1).
 *
 * Three layers, calm front:
 *   1. Quick blocks — one tap to mark vandaag / morgen / dit weekend / deze week
 *      NOT available, plus "herhaal vorige week" (copy last week's blocks forward).
 *   2. Calendar — fine-grained block/unblock (the existing AvailabilityCalendar).
 *   3. Voorkeuren — travel radius, spoed-bereikbaar, vroegste starttijd, wat je
 *      wél/niet wil, payroll/zzp, vrije notitie. Feeds matching (enforcement later).
 *
 * Model unchanged: chef_availability "no row = available"; blocks write
 * available=false rows. Preferences write the CHEF-PR1 chefs columns.
 *
 * Security: server actions resolve the chef via session.user.id → chefs.userId.
 * The user can NEVER write to a different chefId — the lookup IS the auth.
 */

import { and, eq, gte, inArray, lt, lte } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { db } from "@/lib/db/client";
import { chefAvailability, chefs, shifts } from "@/lib/db/schema";
import { fieldClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { TypedForm } from "@/components/forms/TypedForm";
import { recordAuditFromRequest } from "@/lib/audit";
import { bookedShifts, confirmDays, repeatLastWeek, setChefDays } from "@/lib/domain/chef-availability";
import { tellClientsAboutLending } from "@/lib/domain/lending-news";
import { settleDataRequests } from "@/lib/domain/profile-data-requests";
import { sanitizeSkillTags, skillTagsByCategory } from "@/lib/domain/skill-tags";
import {
  addDaysToKey,
  amsterdamDayKey,
  amsterdamMidnightUtc,
  formatDutchDay,
  formatDutchRange,
  weekdayOfKey,
} from "@/lib/dutch-time";
import { getI18n } from "@/lib/i18n/server";
import { fill, INTL_TAG } from "@/lib/i18n/locales";
import { requireAuth } from "@/lib/permissions";

import { AvailabilityCalendar } from "./_components/AvailabilityCalendar";

export const metadata = { title: "Beschikbaarheid" };
export const dynamic = "force-dynamic";

const WEEKS_AHEAD = 8;

/** What you LIKE — keys align with matching's PREFERENCE_SIGNALS so they score. Labels via dict. */
const LIKE_KEYS = [
  "breakfast",
  "hotels",
  "restaurants",
  "banqueting",
  "beachclub",
  "early_shifts",
  "michelin",
  "bbq",
] as const;
/** What you'd rather NOT do (matching enforcement lands in a later PR). */
const AVOID_KEYS = ["zorg", "ontbijt", "late_night", "banqueting", "events"] as const;
/** Earliest-start option values; "" = no preference, else the hour (label via dict). */
const START_HOURS = ["", "6", "7", "8", "9", "10", "12"] as const;

/** Resolve the chef record bound to the current session. Throws on mismatch. */
async function requireChefSelf() {
  const session = await requireAuth("/chef/availability");
  const [chef] = await db
    .select({ id: chefs.id, employmentType: chefs.employmentType })
    .from(chefs)
    .where(eq(chefs.userId, session.user.id))
    .limit(1);
  if (!chef) {
    // User is kind=chef in session but no chef record — admin needs to link
    // them. Send them home.
    redirect("/chef");
  }
  return { chefId: chef.id, userId: session.user.id, employmentType: chef.employmentType };
}

/** Block these days, or free them. A day the office set, or that is approved time off, stays. */
async function changeDays(from: string, to: string, blocked: boolean): Promise<void> {
  const { chefId, userId } = await requireChefSelf();
  const result = await setChefDays({
    chefId,
    from,
    to,
    state: blocked ? "blocked" : "free",
    source: "chef",
    actorUserId: userId,
  });
  if (!result.ok) throw new Error(result.error);
}

async function toggleDate(isoDate: string, blocked: boolean): Promise<void> {
  "use server";
  await changeDays(isoDate, isoDate, blocked);
}

async function setRange(startIso: string, endIso: string, blocked: boolean): Promise<void> {
  "use server";
  await changeDays(startIso, endIso, blocked);
}

/** CHEF-PR1: one-tap "ik ben niet beschikbaar" for a named scope. */
async function quickBlock(fd: FormData): Promise<void> {
  "use server";
  const scope = String(fd.get("scope") ?? "");
  const today = amsterdamDayKey(new Date());
  const sunday = addDaysToKey(today, (7 - weekdayOfKey(today)) % 7);
  const tomorrow = addDaysToKey(today, 1);
  // On a Sunday only today is left of the weekend.
  const saturday = sunday === today ? today : addDaysToKey(sunday, -1);
  if (scope === "today") await changeDays(today, today, true);
  else if (scope === "tomorrow") await changeDays(tomorrow, tomorrow, true);
  else if (scope === "weekend") await changeDays(saturday, sunday, true);
  else if (scope === "week") await changeDays(today, sunday, true);
  revalidatePath("/chef/availability");
}

/** CHEF-PR1: copy last week's own blocks (today-7 … yesterday) forward 7 days. */
async function repeatLastWeekAction(): Promise<void> {
  "use server";
  await repeatLastWeek(await requireChefSelf());
  revalidatePath("/chef/availability");
}

/** FLYWHEEL: the chef says "ik kan die dag". Matching and the bench strip read these rows. */
async function confirmDaysAction(fd: FormData): Promise<void> {
  "use server";
  const { chefId, userId } = await requireChefSelf();
  const result = await confirmDays({ chefId, userId, days: fd.getAll("days").map(String) });
  revalidatePath("/chef/availability");
  redirect(`/chef/availability${result.ok ? "" : `?error=${result.error}`}#beschikbaar`);
}

/** CHEF-PR1: save chef-authored work preferences (feeds matching later). */
async function savePreferences(fd: FormData): Promise<void> {
  "use server";
  const { chefId, employmentType: typeBefore } = await requireChefSelf();
  const num = (k: string): number | null => {
    const v = String(fd.get(k) ?? "").trim();
    if (!v) return null;
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : null;
  };
  // Clamp to sane bounds so a fat-fingered or hostile value can't poison matching.
  const clamp = (n: number | null, lo: number, hi: number): number | null =>
    n == null ? null : Math.min(hi, Math.max(lo, n));
  const likes = fd.getAll("preferences").map(String).filter(Boolean);
  const avoid = fd.getAll("avoid").map(String).filter(Boolean);
  const skills = sanitizeSkillTags(fd.getAll("skillTags").map(String));
  const empRaw = String(fd.get("employmentType") ?? "");
  const employmentType = ["payroll", "zzp", "both"].includes(empRaw)
    ? (empRaw as "payroll" | "zzp" | "both")
    : null;
  const notes = String(fd.get("availabilityNotes") ?? "").trim().slice(0, 1000) || null;

  await db
    .update(chefs)
    .set({
      travelRadiusKm: clamp(num("travelRadiusKm"), 0, 500),
      minStartHour: clamp(num("minStartHour"), 0, 23),
      availableForEmergency: fd.get("availableForEmergency") === "on",
      preferences: likes.length ? likes : null,
      avoidPreferences: avoid.length ? avoid : null,
      skillTags: skills.length ? skills : null,
      employmentType,
      availabilityNotes: notes,
      updatedAt: new Date(),
    })
    .where(eq(chefs.id, chefId));

  await recordAuditFromRequest({
    action: "chef.work_preferences_updated",
    resource: "chefs",
    resourceId: chefId,
    after: { likes: likes.length, avoid: avoid.length, travelRadiusKm: num("travelRadiusKm") },
  });
  await settleDataRequests(chefId);
  await tellClientsAboutLending(chefId, typeBefore);
  revalidatePath("/chef/availability");
  redirect("/chef/availability?ok=prefs#voorkeuren");
}

const QUICK_SCOPES = ["today", "tomorrow", "weekend", "week"] as const;

export default async function ChefAvailabilityPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  const { chefId } = await requireChefSelf();
  const { locale, dict: t } = await getI18n();
  const { error, ok } = await searchParams;
  const confirmError = error === "no_days" || error === "failed" ? t.availability.confirmErrors[error] : null;
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.id, chefId) });

  // Load blocked rows for the next 8 weeks (anything else = available).
  const todayKey = amsterdamDayKey(new Date());
  const today = new Date(todayKey);
  const horizonKey = addDaysToKey(todayKey, WEEKS_AHEAD * 7);
  const keyOf = (r: { date: Date }) => r.date.toISOString().slice(0, 10);

  const rows = await db
    .select({ date: chefAvailability.date, source: chefAvailability.source })
    .from(chefAvailability)
    .where(
      and(
        eq(chefAvailability.chefId, chefId),
        gte(chefAvailability.date, today),
        lte(chefAvailability.date, new Date(horizonKey)),
        eq(chefAvailability.available, false),
      ),
    )
    .orderBy(chefAvailability.date);
  const blockedDates = rows.map(keyOf);
  // Set by the office or by approved time off: the chef sees them but cannot change them here.
  const heldDays: Record<string, "office" | "time_off"> = {};
  for (const r of rows) if (r.source !== "chef") heldDays[keyOf(r)] = r.source;

  // A blocked day takes nobody off a shift. The chef reads on which shifts that matters.
  const bookedDays: Record<string, string> = {};
  for (const b of await bookedShifts([chefId], todayKey, horizonKey)) {
    const day = amsterdamDayKey(b.startsAt);
    const text = `${formatDutchRange(b.startsAt, b.endsAt, undefined, INTL_TAG[locale])} (${b.client})`;
    bookedDays[day] = bookedDays[day] ? `${bookedDays[day]}, ${text}` : text;
  }
  const bookedOnBlocked = blockedDates.flatMap((d) => bookedDays[d] ?? []).join(", ");

  // FLYWHEEL: explicit "ik kan" rows (bounded to the next 14 days) + the payoff count.
  const lastKey = addDaysToKey(todayKey, 14);
  const confirmedRows = await db
    .select({ date: chefAvailability.date })
    .from(chefAvailability)
    .where(
      and(
        eq(chefAvailability.chefId, chefId),
        gte(chefAvailability.date, today),
        lte(chefAvailability.date, new Date(lastKey)),
        eq(chefAvailability.available, true),
      ),
    );
  const confirmedDates = new Set(confirmedRows.map(keyOf));
  let payoffCount = 0;
  if (confirmedDates.size > 0) {
    const openRows = await db
      .select({ startsAt: shifts.startsAt })
      .from(shifts)
      .where(
        and(
          inArray(shifts.status, ["request", "open"]),
          gte(shifts.startsAt, amsterdamMidnightUtc(todayKey)),
          lt(shifts.startsAt, amsterdamMidnightUtc(addDaysToKey(lastKey, 1))),
        ),
      );
    // Bucket on the AMSTERDAM calendar day — chefAvailability.date stores exactly that
    // (a 00:30-Amsterdam shift belongs to that local day, not the previous UTC day).
    payoffCount = openRows.filter((r) => confirmedDates.has(amsterdamDayKey(r.startsAt))).length;
  }
  const nextSeven = Array.from({ length: 7 }, (_, i) => {
    const iso = addDaysToKey(todayKey, i);
    return { iso, label: formatDutchDay(iso, { weekday: "short", day: "numeric" }, INTL_TAG[locale]) };
  });

  const likes = new Set(chef?.preferences ?? []);
  const avoid = new Set(chef?.avoidPreferences ?? []);
  const skills = new Set(chef?.skillTags ?? []);
  const emp = chef?.employmentType ?? "";

  const sectionLabel = "font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy";
  const card = "rounded-lg border border-ink-200 bg-white p-4 md:p-6";

  return (
    <div className="space-y-8">
      <div>
        <p className={sectionLabel}>{t.availability.eyebrow}</p>
        <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">{t.availability.heading}</h1>
        <p className="mt-3 text-sm leading-relaxed text-ink-700">
          {t.availability.introA}
          <strong>{t.availability.introNot}</strong>
          {t.availability.introB}
        </p>
      </div>

      {/* 1 — Quick blocks */}
      <section id="beschikbaar" className={`${card} border-emerald-200`}>
        <p className={sectionLabel}>{t.availability.confirmTitle}</p>
        <p className="mt-1 text-sm text-ink-700">{t.availability.confirmIntro}</p>
        {confirmedDates.size > 0 && !confirmError && (
          <p className="mt-2 rounded bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            ✓ {payoffCount > 0
              ? t.availability.confirmPayoff.replace("{n}", String(payoffCount))
              : t.availability.confirmSaved}
          </p>
        )}
        {confirmError ? (
          <p role="alert" className="mt-2 rounded border border-burgundy/30 bg-burgundy/5 px-3 py-2 text-sm text-burgundy">
            {confirmError}
          </p>
        ) : null}
        <TypedForm action={confirmDaysAction} className="mt-3">
          <div className="flex flex-wrap gap-2">
            {nextSeven.map((d) => {
              const isBlocked = blockedDates.includes(d.iso);
              const isConfirmed = confirmedDates.has(d.iso);
              return (
                <label
                  key={d.iso}
                  className={`cursor-pointer rounded-full border px-3 py-1.5 font-ui text-[12px] ${
                    isBlocked
                      ? "cursor-not-allowed border-ink-100 bg-bg-gray text-ink-300 line-through"
                      : // Visual state follows the CHECKBOX, not the server snapshot — a tap
                        // must be visible before submit (same has-[:checked] pattern as the
                        // preference checkboxes further down this page).
                        "border-ink-200 bg-white text-ink-700 hover:border-emerald-600 has-[:checked]:border-emerald-600 has-[:checked]:bg-emerald-600 has-[:checked]:text-white"
                  }`}
                >
                  <input
                    type="checkbox"
                    name="days"
                    value={d.iso}
                    defaultChecked={isConfirmed}
                    disabled={isBlocked}
                    className="sr-only"
                  />
                  {d.label}
                </label>
              );
            })}
          </div>
          <SubmitButton
            busyText={t.common.busy}
            className="mt-3 rounded bg-emerald-700 px-4 py-2 font-ui text-[11px] font-semibold uppercase tracking-[0.12em] text-white hover:bg-emerald-800"
          >
            {t.availability.confirmCta}
          </SubmitButton>
        </TypedForm>
      </section>

      <section className={card}>
        <p className={sectionLabel}>{t.availability.quickTitle}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {QUICK_SCOPES.map((scope) => (
            <form action={quickBlock} key={scope}>
              <input type="hidden" name="scope" value={scope} />
              <SubmitButton
                busyText={t.common.busy}
                className="rounded-full border border-burgundy/40 bg-burgundy/5 px-4 py-2 font-ui text-[11px] font-medium text-burgundy hover:bg-burgundy/10"
              >
                {t.availability.quick[scope]}
              </SubmitButton>
            </form>
          ))}
          <form action={repeatLastWeekAction}>
            <SubmitButton
              busyText={t.common.busy}
              className="rounded-full border border-ink-200 bg-bg-gray px-4 py-2 font-ui text-[11px] font-medium text-ink-700 hover:bg-ink-100"
            >
              {t.availability.repeatLastWeek}
            </SubmitButton>
          </form>
        </div>
        <p className="mt-2 text-xs text-ink-500">{t.availability.unblockHint}</p>
        {bookedOnBlocked ? (
          <p role="status" className="mt-3 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {fill(t.availability.bookedOnBlocked, { shifts: bookedOnBlocked })}
          </p>
        ) : null}
      </section>

      {/* 2 — Calendar */}
      <section>
        <AvailabilityCalendar
          today={todayKey}
          weeks={WEEKS_AHEAD}
          initialBlockedDates={blockedDates}
          heldDays={heldDays}
          bookedDays={bookedDays}
          toggleDate={toggleDate}
          setRange={setRange}
        />
      </section>

      {/* 3 — Preferred work */}
      <section id="voorkeuren" className={card}>
        <p className={sectionLabel}>{t.availability.prefsTitle}</p>
        <p className="mt-1 text-xs text-ink-500">{t.availability.prefsSubtext}</p>
        <TypedForm action={savePreferences} className="mt-4 space-y-5">
          <fieldset>
            <legend className="text-sm font-medium text-ink-900">{t.availability.likeLegend}</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {LIKE_KEYS.map((key) => (
                <label
                  key={key}
                  className="flex cursor-pointer items-center gap-1.5 rounded-full border border-ink-200 px-3 py-1.5 text-xs text-ink-700 has-[:checked]:border-emerald-300 has-[:checked]:bg-emerald-50 has-[:checked]:text-emerald-800"
                >
                  <input type="checkbox" name="preferences" value={key} defaultChecked={likes.has(key)} className="accent-emerald-600" />
                  {t.availability.like[key]}
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend className="text-sm font-medium text-ink-900">{t.availability.avoidLegend}</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {AVOID_KEYS.map((key) => (
                <label
                  key={key}
                  className="flex cursor-pointer items-center gap-1.5 rounded-full border border-ink-200 px-3 py-1.5 text-xs text-ink-700 has-[:checked]:border-burgundy/40 has-[:checked]:bg-burgundy/5 has-[:checked]:text-burgundy"
                >
                  <input type="checkbox" name="avoid" value={key} defaultChecked={avoid.has(key)} className="accent-burgundy" />
                  {t.availability.avoid[key]}
                </label>
              ))}
            </div>
          </fieldset>

          {/* CHEF-PR5: structured skill tags — what je goed kunt (helpt bij matching).
              group/tag labels come from the skill-tags domain helper (still NL) — deferred. */}
          <fieldset>
            <legend className="text-sm font-medium text-ink-900">{t.availability.skillLegend}</legend>
            <p className="mt-0.5 text-xs text-ink-500">{t.availability.skillSubtext}</p>
            <div className="mt-2 space-y-3">
              {skillTagsByCategory().map((group) => (
                <div key={group.category}>
                  <p className="font-ui text-[10px] uppercase tracking-[0.15em] text-ink-400">
                    {group.label}
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-2">
                    {group.tags.map((t) => (
                      <label
                        key={t.key}
                        className="flex cursor-pointer items-center gap-1.5 rounded-full border border-ink-200 px-3 py-1.5 text-xs text-ink-700 has-[:checked]:border-emerald-500/50 has-[:checked]:bg-emerald-50 has-[:checked]:text-emerald-800"
                      >
                        <input
                          type="checkbox"
                          name="skillTags"
                          value={t.key}
                          defaultChecked={skills.has(t.key)}
                          className="accent-emerald-600"
                        />
                        {t.label}
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="text-sm font-medium text-ink-900">{t.availability.travelRadius}</span>
              <input
                type="number"
                name="travelRadiusKm"
                min={0}
                max={300}
                defaultValue={chef?.travelRadiusKm ?? ""}
                placeholder={t.availability.travelRadiusPlaceholder}
                className={`mt-1 ${fieldClass}`}
              />
            </label>
            <label className="block">
              <span className="text-sm font-medium text-ink-900">{t.availability.earliestStart}</span>
              <select
                name="minStartHour"
                defaultValue={chef?.minStartHour != null ? String(chef.minStartHour) : ""}
                className={`mt-1 ${fieldClass}`}
              >
                {START_HOURS.map((v) => (
                  <option key={v} value={v}>
                    {v === ""
                      ? t.availability.startHourNone
                      : fill(t.availability.startHourBefore, { time: `${v.padStart(2, "0")}:00` })}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <fieldset>
            <legend className="text-sm font-medium text-ink-900">{t.availability.employment}</legend>
            <div className="mt-2 flex flex-wrap gap-4 text-sm text-ink-700">
              {(["payroll", "zzp", "both"] as const).map((v) => (
                <label key={v} className="flex cursor-pointer items-center gap-1.5">
                  <input type="radio" name="employmentType" value={v} defaultChecked={emp === v} className="accent-burgundy" />
                  {t.availability.employmentOpts[v]}
                </label>
              ))}
            </div>
          </fieldset>

          <label className="flex cursor-pointer items-center gap-2 text-sm text-ink-700">
            <input type="checkbox" name="availableForEmergency" defaultChecked={chef?.availableForEmergency ?? false} className="accent-burgundy" />
            {t.availability.emergencyOptIn}
          </label>

          <label className="block">
            <span className="text-sm font-medium text-ink-900">{t.availability.noteLabel}</span>
            <textarea
              name="availabilityNotes"
              rows={2}
              maxLength={1000}
              defaultValue={chef?.availabilityNotes ?? ""}
              placeholder={t.availability.notePlaceholder}
              className={`mt-1 ${fieldClass}`}
            />
          </label>

          <SubmitButton
            busyText={t.common.busy}
            className="rounded-full bg-burgundy px-5 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.15em] text-white hover:bg-burgundy/90"
          >
            {t.availability.savePrefs}
          </SubmitButton>
          {ok === "prefs" ? (
            <p role="status" className="text-sm text-emerald-700">
              {t.availability.prefsSaved}
            </p>
          ) : null}
        </TypedForm>
      </section>
    </div>
  );
}
