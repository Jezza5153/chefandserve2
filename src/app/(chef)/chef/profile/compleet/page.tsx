/**
 * /chef/profile/compleet — "Maak je profiel compleet" (CV-AI-1, chef side).
 *
 * No AI chat, no raw CV text. Three blocks:
 *   0. What is needed to work and be paid (chefOnboardingStatus): kinds of data only, never a value.
 *   1. Completeness gaps (getProfileCompleteness, labels only) → per page what
 *      the chef can fill in there; the rest is for the office.
 *   2. Pending AI suggestions (from the chef's CV) → Accept / Negeer.
 *
 * Accept routes by field-class (in the domain): a SAFE field writes the chef
 * directly; vakniveau (sensitive) files a profile_change_request for the owner.
 * Every action is ownership-scoped (auth IS the lookup + expectChefId guard).
 */
import { eq } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";

import { CallOffice } from "@/components/CallOffice";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { chefOnboardingStatus, missingFromChef } from "@/lib/ai/read-model/onboarding";
import { db } from "@/lib/db/client";
import { chefs } from "@/lib/db/schema";
import { missingItems, neededToWork } from "@/lib/domain/missing-items";
import { getProfileCompleteness } from "@/lib/domain/profile-completeness";
import { settleDataRequests } from "@/lib/domain/profile-data-requests";
import {
  acceptSuggestion,
  dismissSuggestion,
  listPendingSuggestions,
} from "@/lib/domain/profile-suggestions";
import type { Dict } from "@/lib/i18n/get-dict";
import { roleIn } from "@/lib/i18n/in-words";
import { fill } from "@/lib/i18n/locales";
import { getI18n } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/permissions";
import { site } from "@/lib/site";

import { Answered } from "./Answered";

export const metadata = { title: "Profiel compleet maken" };
export const dynamic = "force-dynamic";

const LABEL = "font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy";

function formatVal(field: string, value: unknown, t: Dict): string {
  if (value == null || value === "") return "—";
  if (field === "vakniveau" && typeof value === "string") return roleIn(t, value);
  if (Array.isArray(value)) {
    const names: Record<string, string> = field === "segments" ? t.profileForm.segments : {};
    return value.map((v) => names[v] ?? v).join(", ");
  }
  if (field === "yearsExperience") return fill(t.completeness.years, { n: String(value) });
  return String(value);
}

function Labels({ labels }: { labels: string[] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {labels.map((label) => (
        <span
          key={label}
          className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs text-amber-800"
        >
          {label}
        </span>
      ))}
    </div>
  );
}

function PageLink({ href, cta }: { href: string; cta: string }) {
  return (
    <Link
      href={href}
      className="mt-3 inline-block rounded-full bg-burgundy px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy/90"
    >
      {cta}
    </Link>
  );
}

export default async function ChefProfileCompleetPage() {
  const session = await requireAuth("/chef/profile/compleet");
  const { dict, locale } = await getI18n();
  const t = dict.completeness;
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  if (!chef) {
    return (
      <p className="rounded-lg border border-ink-200 bg-white p-8 text-center text-sm text-ink-500">
        {dict.common.noChefProfile}
      </p>
    );
  }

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
  const suggestions = await listPendingSuggestions(chef.id);

  async function acceptAction(formData: FormData) {
    "use server";
    const s = await requireAuth();
    const me = await db.query.chefs.findFirst({ where: eq(chefs.userId, s.user.id) });
    if (!me) return;
    const suggestionId = String(formData.get("suggestionId") ?? "");
    if (!suggestionId) return;
    const res = await acceptSuggestion({
      suggestionId,
      decidedBy: s.user.id,
      actorKind: "chef",
      expectChefId: me.id, // ownership — only this chef's own suggestions
    });
    await settleDataRequests(me.id);
    redirect(`/chef/profile/compleet?ok=${res.ok ? res.applied : "gone"}`);
  }

  async function dismissAction(formData: FormData) {
    "use server";
    const s = await requireAuth();
    const me = await db.query.chefs.findFirst({ where: eq(chefs.userId, s.user.id) });
    if (!me) return;
    const suggestionId = String(formData.get("suggestionId") ?? "");
    if (!suggestionId) return;
    const res = await dismissSuggestion({ suggestionId, decidedBy: s.user.id, expectChefId: me.id });
    redirect(`/chef/profile/compleet?ok=${res.ok ? "dismissed" : "gone"}`);
  }

  const missing = await missingItems(completeness, chef, dict);
  const onboarding = (await chefOnboardingStatus(chef.id))!;
  const needed = neededToWork(missingFromChef(onboarding), chef.onboardingStatus, dict);
  const idNote = onboarding.idExpired
    ? t.idExpired
    : onboarding.idExpiringSoon
      ? t.idExpiring
      : null;

  return (
    <div>
      <p className={LABEL}>{t.eyebrow}</p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">{t.title}</h1>
      <Answered />
      <p className="mt-3 max-w-prose text-sm text-ink-700">
        {t.introPre}
        <strong>{completeness.score}%</strong> ({t.state[completeness.label]}).
      </p>

      {/* Needed to work and be paid */}
      {needed.page || needed.office.length > 0 || onboarding.idWithOffice || idNote ? (
        <section className="mt-6 rounded-lg border border-burgundy/30 bg-white p-5">
          <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            {t.neededTitle}
          </p>
          {needed.page ? (
            <div className="mt-3">
              <Labels labels={needed.page.labels} />
              <PageLink {...needed.page} />
            </div>
          ) : null}
          {idNote ? <p className="mt-3 text-sm font-medium text-ink-900">{idNote}</p> : null}
          {onboarding.idWithOffice ? (
            <p className="mt-3 text-sm text-ink-700">{t.idWithOffice}</p>
          ) : null}
          {needed.office.length > 0 ? (
            <p className="mt-3 text-sm text-ink-700">
              <strong>{needed.office.join(", ")}</strong>
              {t.neededOfficePost}
              <CallOffice locale={locale} />.
            </p>
          ) : null}
          <p className="mt-3 text-sm text-ink-700">{t.neverByMail}</p>
        </section>
      ) : null}

      {/* Completeness gaps */}
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
        <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">{t.selfTitle}</p>
        {missing.pages.length === 0 ? (
          <p className="mt-2 text-sm text-ink-700">{t.selfDone}</p>
        ) : (
          missing.pages.map((page) => (
            <div key={page.href} className="mt-3 border-t border-ink-100 pt-3 first-of-type:border-0 first-of-type:pt-0">
              <Labels labels={page.labels} />
              <PageLink {...page} />
            </div>
          ))
        )}
        {missing.onRequest.length > 0 ? (
          <p className="mt-3 text-xs text-ink-600">
            {fill(t.onRequest, { items: missing.onRequest.join(t.and) })}
          </p>
        ) : null}
        {missing.waiting.length > 0 ? (
          <p className="mt-3 text-sm text-ink-700">
            <strong>{missing.waiting.join(", ")}</strong>
            {t.waitingPost}
          </p>
        ) : null}
        {missing.office.length > 0 ? (
          <div className="mt-4 border-t border-ink-100 pt-4">
            <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">{t.officeTitle}</p>
            <p className="mt-2 text-sm text-ink-700">
              <strong>{missing.office.join(", ")}</strong>
              {t.officePre}
              <a href={`mailto:${site.email}`} className="text-burgundy underline-offset-4 hover:underline">
                {site.email}
              </a>
              {t.officePost}
            </p>
          </div>
        ) : null}
      </section>

      {/* AI suggestions from CV */}
      {suggestions.length > 0 ? (
        <section className="mt-6 rounded-lg border border-sky-300 bg-sky-50/40 p-5">
          <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-sky-800">
            {t.cvTitle}
          </p>
          <p className="mt-1 text-sm text-ink-700">{t.cvIntro}</p>
          <ul className="mt-4 space-y-4">
            {suggestions.map((s) => (
              <li key={s.id} className="rounded-lg border border-ink-200 bg-white p-4">
                <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
                  {t.suggested[s.field as keyof typeof t.suggested] ?? s.field}
                </p>
                <div className="mt-2 grid gap-1 text-sm text-ink-900">
                  <p>
                    <span className="text-ink-500">{t.cvNow}</span> {formatVal(s.field, s.currentValue, dict)}
                  </p>
                  <p>
                    <span className="text-ink-500">{t.cvProposal}</span>{" "}
                    <strong>{formatVal(s.field, s.proposedValue, dict)}</strong>
                  </p>
                  {s.fieldClass === "sensitive" ? (
                    <p className="text-xs text-ink-500">{t.cvViaOffice}</p>
                  ) : null}
                </div>
                <form action={acceptAction} className="mt-3 flex gap-2">
                  <input type="hidden" name="suggestionId" value={s.id} />
                  <SubmitButton
                    busyText={dict.common.busy}
                    className="rounded-full bg-emerald-600 px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-emerald-700"
                  >
                    {t.cvAdd}
                  </SubmitButton>
                  <SubmitButton
                    busyText={dict.common.busy}
                    formAction={dismissAction}
                    className="rounded-full border border-ink-300 bg-white px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-600 hover:bg-bg-gray"
                  >
                    {t.cvIgnore}
                  </SubmitButton>
                </form>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="mt-6 text-xs text-ink-500">
        {t.backPre}
        <Link href="/chef/profile" className="text-burgundy hover:underline">
          {t.backLink}
        </Link>
        .
      </p>
    </div>
  );
}
