/**
 * Chef deep-dive read-model — the assistant's window into a single chef's real track
 * record + feedback. Wraps the hardened Chef-360 domain readers (chef-history.ts) so the
 * AI answers "is Daniel betrouwbaar / hoeveel heeft hij verdiend / wat zeggen klanten" with
 * the SAME audited numbers the admin chef page shows — no fabrication. Enum codes are
 * humanised through labels.ts so the brain gets readable Dutch, not raw values.
 *
 * Ratings are internal-only V1; the owner (admin) sees the full picture — these tools are
 * owner-gated (chefs.read), so that's correct.
 */
import { eq } from "drizzle-orm";

import { clientsOfChef } from "@/lib/ai/read-model/ids";
import { db } from "@/lib/db/client";
import { chefs } from "@/lib/db/schema";
import { getChefWorkSummary, getChefFeedbackSummary } from "@/lib/domain/chef-history";
import { buildChefTrends } from "@/lib/domain/chef-trends";
import { getProfileCompleteness } from "@/lib/domain/profile-completeness";
import { getChefDailySeries } from "@/lib/domain/metrics-history";
import { DEFINITIONS } from "@/lib/domain/report-definitions";
import { hasActiveSubscription } from "@/lib/domain/push-subscriptions";
import { formatChefRole, formatSegment, formatClientType } from "@/lib/labels";
import { env } from "@/lib/env";
import { whatsAppConfigured } from "@/lib/whatsapp";

/** id → name/role/status, or null if the chef doesn't exist. */
async function loadChef(chefId: string) {
  const [chef] = await db
    .select({
      id: chefs.id,
      fullName: chefs.fullName,
      vakniveau: chefs.vakniveau,
      status: chefs.status,
      city: chefs.city,
    })
    .from(chefs)
    .where(eq(chefs.id, chefId))
    .limit(1);
  return chef ?? null;
}

export async function chefWorkSummary(chefId: string) {
  const chef = await loadChef(chefId);
  if (!chef) return null;
  const [s, clientIds] = await Promise.all([getChefWorkSummary(chefId), clientsOfChef(chefId)]);
  return {
    chef: {
      id: chef.id,
      name: chef.fullName,
      vakniveau: formatChefRole(chef.vakniveau),
      status: chef.status,
      city: chef.city,
    },
    totalHoursWorked: s.totalHoursWorked,
    completedShifts: s.completedShifts,
    upcomingShifts: s.upcomingShifts,
    reliability: {
      proposed: s.proposedCount,
      accepted: s.acceptedCount,
      declined: s.declinedCount,
      cancelled: s.cancelledCount,
      noShow: s.noShowCount,
    },
    averageRating: s.averageRating,
    ratingCount: s.ratingCount,
    lastWorkedAt: s.lastWorkedAt,
    topClients: s.topClients.map((c) => ({ clientId: clientIds.get(c.name), ...c })),
    topSegments: s.topSegments.map((x) => ({ segment: formatSegment(x.segment), count: x.count })),
    topClientTypes: s.topClientTypes.map((x) => ({ clientType: formatClientType(x.clientType), count: x.count })),
  };
}

export type ChefWorkSummary = NonNullable<Awaited<ReturnType<typeof chefWorkSummary>>>;

export async function chefFeedback(chefId: string) {
  const chef = await loadChef(chefId);
  if (!chef) return null;
  const [fb, clientIds] = await Promise.all([getChefFeedbackSummary(chefId), clientsOfChef(chefId)]);
  return {
    chef: { id: chef.id, name: chef.fullName },
    recent: fb.recent.map((r) => ({ clientId: clientIds.get(r.clientName ?? ""), ...r })),
    topTags: fb.topTags,
  };
}

export type ChefFeedback = NonNullable<Awaited<ReturnType<typeof chefFeedback>>>;

/**
 * Trend + churn-risk signals (last ~13 weeks of snapshots). Drops the raw sparkline
 * arrays — the brain reasons over the churn label, week-over-week deltas and rates, not
 * the visual. Churn level + reasons are deterministic + explainable (never a magic score).
 */
export async function chefTrends(chefId: string) {
  const chef = await loadChef(chefId);
  if (!chef) return null;
  const t = buildChefTrends(await getChefDailySeries(chefId, 90));
  return {
    chef: { id: chef.id, name: chef.fullName },
    churn: t.churn,
    daysSinceLastWorked: t.daysSinceLastWorked,
    ratingAvg28d: t.ratingAvg28d,
    acceptanceRate28d: t.acceptanceRate28d,
    hasEnoughHistory: t.hasEnoughHistory,
    deltas7d: { hours: t.hoursDelta, tariefmargeEur: t.marginDelta, completedShifts: t.shiftsDelta },
    uitleg: DEFINITIONS.rateMargin,
  };
}

export type ChefTrendsView = NonNullable<Awaited<ReturnType<typeof chefTrends>>>;

/** Profile completeness — score + label + which critical/nice-to-have fields are missing.
 *  Answers "waarom is deze chef nog niet goed te matchen/voorstellen". */
export async function chefProfileCompleteness(chefId: string) {
  const [chef] = await db
    .select({
      id: chefs.id,
      fullName: chefs.fullName,
      vakniveau: chefs.vakniveau,
      city: chefs.city,
      segments: chefs.segments,
      yearsExperience: chefs.yearsExperience,
      hourlyRateMinCents: chefs.hourlyRateMinCents,
      hourlyRateMaxCents: chefs.hourlyRateMaxCents,
      email: chefs.email,
      phone: chefs.phone,
      specialties: chefs.specialties,
      languages: chefs.languages,
      postcode: chefs.postcode,
      transportMode: chefs.transportMode,
      preferences: chefs.preferences,
    })
    .from(chefs)
    .where(eq(chefs.id, chefId))
    .limit(1);
  if (!chef) return null;
  const c = getProfileCompleteness({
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
  return { chef: { id: chef.id, name: chef.fullName }, ...c };
}

/**
 * Reachability — can we actually reach this chef, and via which channels?
 * Owner observability over the comms surfaces (in-app bell / web push /
 * WhatsApp). Booleans only — no phone/email values returned (AVG).
 */
export async function chefReachability(chefId: string) {
  const [chef] = await db
    .select({
      name: chefs.fullName,
      email: chefs.email,
      phone: chefs.phone,
      whatsappEnabled: chefs.whatsappEnabled,
      userId: chefs.userId,
    })
    .from(chefs)
    .where(eq(chefs.id, chefId))
    .limit(1);
  if (!chef) return null;
  const push = chef.userId ? await hasActiveSubscription(chef.userId) : false;
  const whatsapp =
    Boolean(chef.phone) &&
    chef.whatsappEnabled &&
    env.CHEF_WHATSAPP_ENABLED === "true" &&
    whatsAppConfigured();
  return {
    chef: { id: chefId, name: chef.name },
    inApp: Boolean(chef.userId), // portal account → bell + (if subscribed) push
    push,
    whatsapp,
    email: Boolean(chef.email),
    whatsappOwnerEnabled: chef.whatsappEnabled, // owner toggle state (CHEF-15)
  };
}
