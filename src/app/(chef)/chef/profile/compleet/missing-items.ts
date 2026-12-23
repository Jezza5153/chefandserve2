/** Who can add each missing part of a chef's profile, and on which page. */
import { and, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { profileChangeRequests } from "@/lib/db/schema";
import { FIELD_LABELS } from "@/lib/domain/profile-data-requests";
import type { Completeness } from "@/lib/domain/profile-completeness";

type Page = { href: string; cta: string };
type Item = { label: string; page?: Page };

const PROFILE: Page = { href: "/chef/profile", cta: "Profiel bijwerken" };
const PREFERENCES: Page = { href: "/chef/availability#voorkeuren", cta: "Voorkeuren invullen" };
const ONBOARDING: Page = { href: "/chef/onboarding", cta: "Naar je onboarding" };
const DOCUMENTS: Page = { href: "/chef/documenten", cta: "Naar je documenten" };

/** Keys of `getProfileCompleteness`. An item without a page is filled in by the office. */
const ITEMS: Record<string, Item> = {
  vakniveau: { label: "Vakniveau", page: PROFILE },
  stad: { label: "Plaats", page: PROFILE },
  tarief: { label: "Uurtarief", page: PROFILE },
  contact: { label: "Telefoon", page: PROFILE },
  segmenten: { label: "Segmenten", page: PROFILE },
  specialiteiten: { label: "Specialiteiten", page: PROFILE },
  talen: { label: "Talen", page: PROFILE },
  vervoer: { label: "Vervoer", page: PROFILE },
  voorkeuren: { label: "Voorkeuren", page: PREFERENCES },
  postcode: { label: "Postcode", page: ONBOARDING },
  ervaring: { label: "Jaren ervaring" },
};

/** Items the office confirms, with the `field` of their row in `profile_change_requests`. */
const REQUEST_FIELD: Record<string, string> = { vakniveau: "vakniveau", tarief: "hourlyRate" };

export type MissingItems = {
  /** What the chef fills in, per page. */
  pages: (Page & { labels: string[] })[];
  onRequest: string[];
  /** Already proposed by the chef: the office has to decide. */
  waiting: string[];
  office: string[];
};

export async function missingItems(
  completeness: Pick<Completeness, "missingCritical" | "missingNiceToHave">,
  chef: { id: string; onboardingStatus: string },
): Promise<MissingItems> {
  const requests = await db
    .select({ field: profileChangeRequests.field })
    .from(profileChangeRequests)
    .where(and(eq(profileChangeRequests.chefId, chef.id), eq(profileChangeRequests.status, "pending")));
  const requested = new Set(requests.map((r) => r.field));

  const pages: MissingItems["pages"] = [];
  const onRequest: string[] = [];
  const waiting: string[] = [];
  const office: string[] = [];
  for (const key of [...completeness.missingCritical, ...completeness.missingNiceToHave]) {
    const { label, page }: Item = ITEMS[key] ?? { label: key };
    // A submitted onboarding form is read-only for the chef.
    if (!page || (page === ONBOARDING && chef.onboardingStatus === "submitted")) {
      office.push(label);
      continue;
    }
    const requestField = REQUEST_FIELD[key];
    if (requestField && requested.has(requestField)) {
      waiting.push(label);
      continue;
    }
    if (requestField) onRequest.push(label);
    const known = pages.find((p) => p.href === page.href);
    if (known) known.labels.push(label);
    else pages.push({ ...page, labels: [label] });
  }
  return { pages, onRequest, waiting, office };
}

export type NeededToWork = {
  page: (Page & { labels: string[] }) | null;
  office: string[];
};

/**
 * What has to be there before a chef can work and be paid, out of `missingFromChef`: the kinds of data,
 * never a value. Until the onboarding is sent in it all goes there. After that a chef can only still
 * send the copy of the ID.
 */
export function neededToWork(missing: string[], onboardingStatus: string): NeededToWork {
  const labels = (keys: string[]) => keys.map((key) => FIELD_LABELS[key] ?? key);
  if (missing.length === 0) return { page: null, office: [] };
  if (onboardingStatus !== "submitted") return { page: { ...ONBOARDING, labels: labels(missing) }, office: [] };
  const copy = missing.filter((key) => key === "ID-kopie");
  return {
    page: copy.length > 0 ? { ...DOCUMENTS, labels: labels(copy) } : null,
    office: labels(missing.filter((key) => key !== "ID-kopie")),
  };
}
