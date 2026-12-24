/**
 * /chef/profile — PR-CHEF-4 rebuild.
 *
 * Two zones:
 *
 *   DIRECT EDITABLE (chef writes immediately):
 *     phone, city, transport, languages, specialties, segments (free-text+multi via simple inputs)
 *
 *   REQUEST CHANGE (chef proposes, the owner approves):
 *     fullName, email, vakniveau, hourlyRateMinCents, hourlyRateMaxCents
 *     → INSERT profile_change_requests
 *
 * Server actions:
 *   saveProfile(formData)         — direct edit, audit-logged
 *   requestChange(formData)       — INSERT profile_change_requests + admin email
 */

import { and, desc, eq, isNull } from "drizzle-orm";

import { ProfileForm } from "./ProfileForm";
import { RequestChangeFormSection } from "./RequestChangeFormSection";
import { db } from "@/lib/db/client";
import {
  chefDocuments,
  chefs,
  profileChangeRequests,
  transportModeEnum,
} from "@/lib/db/schema";
import { recordAuditFromRequest } from "@/lib/audit";
import { chefChangeFieldLabel, formatChefChangeValue } from "@/lib/chef-profile-change-labels";
import { settleDataRequests } from "@/lib/domain/profile-data-requests";
import { getChefSummaryForChef } from "@/lib/domain/ratings";
import { listPendingSuggestions } from "@/lib/domain/profile-suggestions";
import { formatDutchDay } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { parseEuroCents } from "@/lib/euro";
import { formatEuro } from "@/lib/hours-labels";
import { sendEmail } from "@/lib/email";
import {
  createNotificationsFanOut,
  enqueueIntegrationEvent,
  recordEmailMessage,
} from "@/lib/integrations";
import { recipientsFor } from "@/lib/notifications";
import { roleIn } from "@/lib/i18n/in-words";
import { getI18n } from "@/lib/i18n/server";
import { fill, INTL_TAG } from "@/lib/i18n/locales";
import { type Dict } from "@/lib/i18n/get-dict";
import { requireAuth } from "@/lib/permissions";
import { LONGEST, tooLong } from "@/lib/profile-limits";
import { CHEF_AVERAGE_MIN_COUNT } from "@/lib/rating-tags";
import { redirect } from "next/navigation";

export const metadata = { title: "Mijn profiel" };
export const dynamic = "force-dynamic";

type Segment =
  | "casual"
  | "fine_dining"
  | "hotel"
  | "banqueting"
  | "catering"
  | "event"
  | "corporate"
  | "michelin";

/** Answers why nothing was saved. */
async function saveProfile(formData: FormData): Promise<string | null> {
  "use server";
  const session = await requireAuth();
  const { dict: t } = await getI18n();
  const chef = await db.query.chefs.findFirst({
    where: eq(chefs.userId, session.user.id),
  });
  if (!chef) return t.common.noChefProfile;

  const long = tooLong(formData, [
    { name: "phone", label: t.profileForm.phone, max: LONGEST.phone, stored: chef.phone },
    { name: "city", label: t.profileForm.city, max: LONGEST.city, stored: chef.city },
    { name: "languages", label: t.profileForm.languages, max: LONGEST.languages, stored: chef.languages?.join(", ") },
    { name: "specialties", label: t.profileForm.specialties, max: LONGEST.text, stored: chef.specialties },
  ]);
  if (long) return fill(t.profile.errTooLong, { field: long.label, max: long.max });

  const phone = String(formData.get("phone") ?? "").trim() || null;
  const city = String(formData.get("city") ?? "").trim() || null;
  const transportMode = transportModeEnum.enumValues.find((v) => v === formData.get("transportMode")) ?? null;
  const languages = String(formData.get("languages") ?? "")
    .split(",")
    .map((l) => l.trim().toLowerCase())
    .filter(Boolean);
  const specialties = String(formData.get("specialties") ?? "").trim() || null;
  const segments = formData.getAll("segments").map((s) => String(s)) as Segment[];

  const before = {
    phone: chef.phone,
    city: chef.city,
    transportMode: chef.transportMode,
    languages: chef.languages,
    specialties: chef.specialties,
    segments: chef.segments,
  };

  await db
    .update(chefs)
    .set({
      phone,
      city,
      transportMode,
      languages: languages.length > 0 ? languages : null,
      specialties,
      segments: segments.length > 0 ? segments : null,
      updatedAt: new Date(),
    })
    .where(eq(chefs.id, chef.id));

  await recordAuditFromRequest({
    userId: session.user.id,
    action: "chef.profile_updated",
    resource: "chefs",
    resourceId: chef.id,
    before,
    after: { phone, city, transportMode, languages, specialties, segments },
  });

  // Outbox event — future Payingit/accounting can subscribe.
  await enqueueIntegrationEvent({
    provider: "internal",
    eventType: "chef.updated",
    entityType: "chef",
    entityId: chef.id,
    payload: { phone, city, transportMode, languages, specialties, segments },
    idempotencyKey: `chef.updated:${chef.id}:${Date.now()}`,
  });
  await settleDataRequests(chef.id);

  redirect("/chef/profile?ok=saved");
}

/** Answers why a request is refused. */
async function requestChange(formData: FormData): Promise<string | null> {
  "use server";
  const session = await requireAuth();
  const { dict: t } = await getI18n();
  const chef = await db.query.chefs.findFirst({
    where: eq(chefs.userId, session.user.id),
  });
  if (!chef) return t.common.noChefProfile;

  const field = String(formData.get("field") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!field || reason.length < 5) return t.profile.errIncomplete;
  const long = tooLong(formData, [
    { name: "proposed", label: t.profile.field[field as keyof Dict["profile"]["field"]] ?? field, max: field === "email" ? LONGEST.email : LONGEST.name },
    { name: "reason", label: t.profileForm.reasonLabel, max: LONGEST.reason },
  ]);
  if (long) return fill(t.profile.errTooLong, { field: long.label, max: long.max });

  let currentValue: unknown = null;
  let proposedValue: unknown = null;
  switch (field) {
    case "hourlyRate": {
      currentValue = {
        min: chef.hourlyRateMinCents,
        max: chef.hourlyRateMaxCents,
      };
      const min = parseEuroCents(formData.get("hourlyRateMin"));
      if (min.error) return `${t.profileForm.rateMin}: ${t.common.amountProblem[min.error]}`;
      const max = parseEuroCents(formData.get("hourlyRateMax"));
      if (max.error) return `${t.profileForm.rateMax}: ${t.common.amountProblem[max.error]}`;
      if (min.cents === null || max.cents === null) return t.profile.errIncomplete;
      if (max.cents < min.cents) return t.profile.errBadRate;
      proposedValue = { min: min.cents, max: max.cents };
      break;
    }
    case "fullName":
      currentValue = chef.fullName;
      proposedValue = String(formData.get("proposed") ?? "").trim();
      if (!proposedValue) return t.profile.errIncomplete;
      break;
    case "email":
      currentValue = chef.email;
      proposedValue = String(formData.get("proposed") ?? "").trim().toLowerCase();
      if (!proposedValue) return t.profile.errIncomplete;
      break;
    case "vakniveau":
      currentValue = chef.vakniveau;
      proposedValue = String(formData.get("proposed") ?? "");
      if (!proposedValue) return t.profile.errIncomplete;
      break;
    default:
      return t.profile.errIncomplete;
  }

  const [req] = await db
    .insert(profileChangeRequests)
    .values({
      chefId: chef.id,
      field,
      currentValue: currentValue as never,
      proposedValue: proposedValue as never,
      reason,
    })
    .returning({ id: profileChangeRequests.id });

  await recordAuditFromRequest({
    userId: session.user.id,
    action: "chef.profile_change_requested",
    resource: "profile_change_requests",
    resourceId: req.id,
    after: { field, reason },
  });

  // Notify admins (routable via existing 'chef_submission_received' fallback)
  // We'll piggyback on an existing route; a dedicated event 'profile_change_request'
  // is added later in notification routes admin UI.
  const adminEmails = await recipientsFor("chef_submission_received");
  if (adminEmails.length > 0) {
    const label = chefChangeFieldLabel(field);
    const about = {
      template: "ChefProfileChangeRequestInline",
      eventKey: "profile_change_request",
      entityType: "profile_change_requests",
      entityId: req.id,
    };
    const sent = await sendEmail({
      to: adminEmails,
      subject: `Wijzigingsverzoek van ${chef.fullName}: ${label}`,
      about,
      // Plain text via a tiny inline template — no React Email needed for V1
      // (we'll add a proper template in PR-CHEF-5 polish if it gets noisy).
      react: (
        <div>
          <h1>{`Wijzigingsverzoek van ${chef.fullName}`}</h1>
          <p>
            <strong>Veld:</strong> {label}
            <br />
            <strong>Huidige waarde:</strong> {formatChefChangeValue(field, currentValue)}
            <br />
            <strong>Voorgesteld:</strong> {formatChefChangeValue(field, proposedValue)}
            <br />
            <strong>Toelichting:</strong> {reason}
          </p>
          <p>
            Open in admin:{" "}
            <a href={`${process.env.NEXT_PUBLIC_APP_URL}/admin/business/chefs/${chef.id}`}>
              chef-detail
            </a>
            .
          </p>
        </div>
      ),
    });
    if (sent.ok) {
      // The other recipients are on record through sendEmail().
      await recordEmailMessage({ providerMessageId: sent.id, toEmail: adminEmails[0]!, ...about });
    }
  }

  // Best-effort fan-out notification to all admin users
  // (we'd ideally resolve user ids from email here; for V1 we skip and
  // rely on the email send above).
  void createNotificationsFanOut;

  redirect("/chef/profile?ok=requested");
}

export default async function ChefProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string }>;
}) {
  const session = await requireAuth("/chef/profile");
  const { dict: t } = await getI18n();
  const sp = await searchParams;

  const [chef] = await db
    .select()
    .from(chefs)
    .where(eq(chefs.userId, session.user.id))
    .limit(1);

  if (!chef) {
    return (
      <div>
        <h1 className="font-serif text-3xl text-ink-900">{t.profile.noProfileHeading}</h1>
        <p className="mt-4 text-sm text-ink-700">{t.profile.noProfileBody}</p>
      </div>
    );
  }

  const [photo] = await db
    .select({ id: chefDocuments.id })
    .from(chefDocuments)
    .where(
      and(
        eq(chefDocuments.chefId, chef.id),
        eq(chefDocuments.type, "photo"),
        isNull(chefDocuments.deletedAt),
      ),
    )
    .orderBy(desc(chefDocuments.createdAt))
    .limit(1);

  // Pending change requests
  const pending = await db
    .select()
    .from(profileChangeRequests)
    .where(
      and(
        eq(profileChangeRequests.chefId, chef.id),
        eq(profileChangeRequests.status, "pending"),
      ),
    )
    .orderBy(desc(profileChangeRequests.createdAt));

  // PR-KLANT-5: own rating summary (average only from CHEF_AVERAGE_MIN_COUNT ratings, no comments).
  const ratingSummary = await getChefSummaryForChef(chef.id);
  const pendingSuggestions = await listPendingSuggestions(chef.id);

  const flashOk =
    sp.ok === "saved"
      ? t.profile.flashSaved
      : sp.ok === "requested"
        ? t.profile.flashRequested
        : null;

  return (
    <div>
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        {t.profile.eyebrow}
      </p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">
        {chef.fullName}
      </h1>
      <p className="mt-2 text-sm text-ink-500">{t.profile.intro}</p>

      {/* CV-AI-1: nudge to the "maak je profiel compleet" surface */}
      <a
        href="/chef/profile/compleet"
        className={`mt-4 flex items-center justify-between gap-3 rounded-lg border p-4 ${
          pendingSuggestions.length > 0
            ? "border-sky-300 bg-sky-50/60"
            : "border-ink-200 bg-white"
        }`}
      >
        <span className="text-sm text-ink-800">
          {pendingSuggestions.length > 0 ? (
            <>
              {t.profile.cvSuggestionsPre}
              <strong>
                {fill(t.profile.cvSuggestionsBold, {
                  n: pendingSuggestions.length,
                  unit: pendingSuggestions.length === 1 ? t.profile.suggestionOne : t.profile.suggestionMany,
                })}
              </strong>
              {t.profile.cvSuggestionsPost}
            </>
          ) : (
            <>{t.profile.completeProfile}</>
          )}
        </span>
        <span className="shrink-0 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy">
          {t.profile.view}
        </span>
      </a>

      {flashOk ? (
        <p className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          {flashOk}
        </p>
      ) : null}

      {/* Mijn gegevens & werkprofiel — read-only snapshot */}
      <section className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
        <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
          {t.profile.detailsHeading}
        </h2>
        <div className="mt-4 grid gap-6 sm:grid-cols-[120px_1fr]">
        <div className="aspect-square overflow-hidden rounded-lg border border-ink-200 bg-bg-gray">
          {photo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`/api/chef-photo/${photo.id}`}
              alt={chef.fullName}
              className="size-full object-cover"
            />
          ) : (
            <div className="flex size-full items-center justify-center font-serif text-3xl text-ink-200">
              {chef.fullName
                .split(" ")
                .map((p) => p[0])
                .filter(Boolean)
                .slice(0, 2)
                .join("")
                .toUpperCase()}
            </div>
          )}
        </div>
        <div className="text-sm">
          <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
            {t.profile.emailLabel}
          </p>
          <p className="text-ink-900">{chef.email}</p>
          <p className="mt-3 font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
            {t.profile.levelLabel}
          </p>
          <p className="text-ink-900">
            {chef.vakniveau ? roleIn(t, chef.vakniveau) : "—"} · {chef.yearsExperience ?? "—"} {t.profile.yearUnit}
          </p>
          <p className="mt-3 font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
            {t.profile.currentRate}
          </p>
          <p className="text-ink-900">
            {chef.hourlyRateMinCents ? formatEuro(chef.hourlyRateMinCents) : "—"} –{" "}
            {chef.hourlyRateMaxCents ? formatEuro(chef.hourlyRateMaxCents) : "—"} {t.profile.perHour}
          </p>

          {ratingSummary.hasFeedback ? (
            <>
              <p className="mt-3 font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
                {t.profile.feedbackLabel}
              </p>
              <p className="text-ink-900">
                {fill(
                  ratingSummary.ratingCount === 1 ? t.profile.feedbackOne : t.profile.feedbackMany,
                  { n: ratingSummary.ratingCount },
                )}
                {ratingSummary.averageRating != null ? (
                  fill(t.profile.feedbackAvg, { avg: ratingSummary.averageRating.toFixed(1) })
                ) : (
                  <span className="text-ink-500">
                    {fill(t.profile.feedbackAvgPending, { min: CHEF_AVERAGE_MIN_COUNT })}
                  </span>
                )}
              </p>
            </>
          ) : null}
        </div>
      </div>
      </section>

      {pending.length > 0 ? (
        <section className="mt-10 rounded-lg border border-burgundy/30 bg-burgundy/5 p-5">
          <h2 className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
            {t.profile.pendingHeading}
          </h2>
          <ul className="mt-3 space-y-2 text-sm">
            {pending.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-ink-900">
                    {t.profile.field[p.field as keyof Dict["profile"]["field"]] ?? p.field}
                  </p>
                  <p className="text-xs text-ink-500">{p.reason}</p>
                </div>
                <span className="rounded-full bg-amber-100 px-2 py-0.5 font-ui text-[9px] uppercase tracking-wider text-amber-800">
                  {t.profile.pendingChip}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Editable section */}
      <ProfileForm
        chef={{
          phone: chef.phone,
          city: chef.city,
          transportMode: chef.transportMode,
          languages: chef.languages,
          specialties: chef.specialties,
          segments: (chef.segments ?? []) as readonly string[],
        }}
        saveAction={saveProfile}
      />

      {/* Request-change section */}
      <RequestChangeFormSection
        chef={{
          fullName: chef.fullName,
          email: chef.email,
          vakniveau: chef.vakniveau,
          hourlyRateMinCents: chef.hourlyRateMinCents,
          hourlyRateMaxCents: chef.hourlyRateMaxCents,
        }}
        requestAction={requestChange}
      />

      {/* Documents — PR-CHEF-12 */}
      <DocumentsSection chefId={chef.id} />

      {/* PR-CHEF-2a: chefs.notes is INTERNAL admin-only — never shown to the chef
          (staff write candid remarks there). A chef-visible message channel is 2b. */}
    </div>
  );
}

async function DocumentsSection({ chefId }: { chefId: string }) {
  const { locale, dict: t } = await getI18n();
  const docs = await db
    .select()
    .from(chefDocuments)
    .where(
      and(
        eq(chefDocuments.chefId, chefId),
        isNull(chefDocuments.deletedAt),
      ),
    )
    .orderBy(desc(chefDocuments.createdAt));

  const dateOpts = { day: "numeric", month: "short", year: "numeric" } as const;
  // Until chefs get messages about their documents, the office tells about a refusal itself.
  const shownStatus = (status: string) =>
    status === "rejected" && env.DOCUMENT_CHEF_MESSAGES_ENABLED !== "true" ? "uploaded" : status;

  return (
    <section className="mt-10">
      <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        {t.profile.documentsHeading}
      </h2>
      {docs.length === 0 ? (
        <p className="mt-3 rounded-lg border border-ink-200 bg-white p-4 text-sm text-ink-500">
          {t.profile.documentsEmpty}
        </p>
      ) : (
        <ul className="mt-3 space-y-2">
          {docs.map((d) => (
            <li
              key={d.id}
              className="flex items-center justify-between gap-3 rounded border border-ink-200 bg-white px-4 py-3 text-sm"
            >
              <div className="min-w-0">
                <a
                  href={`/api/chef-document/${d.id}`}
                  className="text-ink-900 hover:text-burgundy hover:underline"
                >
                  {d.filename}
                </a>
                <p className="mt-0.5 text-xs text-ink-500">
                  {t.profile.docType[d.type as keyof Dict["profile"]["docType"]] ?? d.type} ·{" "}
                  {formatDutchDay(d.createdAt, dateOpts, INTL_TAG[locale])}
                  {d.expiresAt
                    ? ` · ${fill(t.profile.docExpires, { date: formatDutchDay(d.expiresAt, dateOpts, INTL_TAG[locale]) })}`
                    : ""}
                </p>
              </div>
              <div className="shrink-0 space-x-2">
                <DocVisibilityChip clientVisible={d.clientVisible} t={t} />
                <DocStatusChip status={shownStatus(d.status)} t={t} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DocVisibilityChip({ clientVisible, t }: { clientVisible: boolean; t: Dict }) {
  return (
    <span
      className={`rounded-full px-2 py-0.5 font-ui text-[9px] uppercase tracking-wider ${
        clientVisible
          ? "bg-blue-100 text-blue-700"
          : "bg-bg-gray text-ink-700"
      }`}
      title={clientVisible ? t.profile.docClientVisibleTitle : t.profile.docInternalTitle}
    >
      {clientVisible ? t.profile.docClientVisible : t.profile.docInternal}
    </span>
  );
}

function DocStatusChip({ status, t }: { status: string; t: Dict }) {
  const tone: Record<string, string> = {
    uploaded: "bg-bg-gray text-ink-700",
    needs_review: "bg-amber-100 text-amber-800",
    verified: "bg-emerald-100 text-emerald-700",
    expired: "bg-burgundy/10 text-burgundy",
    rejected: "bg-red-100 text-red-700",
  };
  return (
    <span
      className={`rounded-full px-2 py-0.5 font-ui text-[9px] uppercase tracking-wider ${tone[status] ?? "bg-bg-gray text-ink-700"}`}
    >
      {t.profile.docStatus[status as keyof Dict["profile"]["docStatus"]] ?? status}
    </span>
  );
}
