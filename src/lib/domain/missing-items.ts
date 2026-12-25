/** Who can add each missing part of a chef's profile, and on which page. */
import { and, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { profileChangeRequests } from "@/lib/db/schema";
import type { Completeness } from "@/lib/domain/profile-completeness";
import { getDict, type Dict } from "@/lib/i18n/get-dict";

type Page = { href: string; cta: string };
type PageKey = keyof Dict["completeness"]["cta"];

const HREF: Record<PageKey, string> = {
  profile: "/chef/profile",
  preferences: "/chef/availability#voorkeuren",
  onboarding: "/chef/onboarding",
  documents: "/chef/documenten",
};
const pageIn = (t: Dict, key: PageKey): Page => ({ href: HREF[key], cta: t.completeness.cta[key] });

/** Where the chef fills in an item of `getProfileCompleteness`. One without a page is filled in by the office. */
const PAGE_OF: Record<string, PageKey> = {
  vakniveau: "profile",
  stad: "profile",
  tarief: "profile",
  contact: "profile",
  segmenten: "profile",
  specialiteiten: "profile",
  talen: "profile",
  vervoer: "profile",
  voorkeuren: "preferences",
  postcode: "onboarding",
};

/** The word for a key in the language of the chef. A key without a word stays as it is. */
const wordFor = (words: Record<string, string>, key: string) => (Object.hasOwn(words, key) ? words[key]! : key);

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
  t: Dict = getDict("nl"),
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
    const label = wordFor(t.completeness.item, key);
    const pageKey = PAGE_OF[key];
    // A submitted onboarding form is read-only for the chef.
    if (!pageKey || (pageKey === "onboarding" && chef.onboardingStatus === "submitted")) {
      office.push(label);
      continue;
    }
    const requestField = REQUEST_FIELD[key];
    if (requestField && requested.has(requestField)) {
      waiting.push(label);
      continue;
    }
    if (requestField) onRequest.push(label);
    const known = pages.find((p) => p.href === HREF[pageKey]);
    if (known) known.labels.push(label);
    else pages.push({ ...pageIn(t, pageKey), labels: [label] });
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
export function neededToWork(missing: string[], onboardingStatus: string, t: Dict = getDict("nl")): NeededToWork {
  const labels = (keys: string[]) => keys.map((key) => wordFor(t.completeness.needed, key));
  if (missing.length === 0) return { page: null, office: [] };
  if (onboardingStatus !== "submitted") return { page: { ...pageIn(t, "onboarding"), labels: labels(missing) }, office: [] };
  const copy = missing.filter((key) => key === "ID-kopie");
  return {
    page: copy.length > 0 ? { ...pageIn(t, "documents"), labels: labels(copy) } : null,
    office: labels(missing.filter((key) => key !== "ID-kopie")),
  };
}
