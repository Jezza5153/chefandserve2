/**
 * "Klaar voor jou": the few things that wait for this person now, each in one sentence. Worked out from
 * the database every time, so it is never old. No model takes part and nothing is stored.
 *
 * What somebody put away for himself (`dashboard-signal-state.ts`) stays away until it changes.
 */
import { hoursThatHang, papersOfBookedChefs } from "@/lib/ai/read-model/risks";
import { findLowRatings, findStaleOpenShifts } from "@/lib/ai/read-model/watchdog";
import { DOCUMENT_LABELS } from "@/lib/domain/chef-papers";
import { isSignalHidden, loadSignalStates } from "@/lib/domain/dashboard-signal-state";
import { dayText, nightlyChecks } from "@/lib/domain/nightly-checks";
import { addDaysToKey, amsterdamDayKey, daysBetweenKeys, formatDutchDateTime } from "@/lib/dutch-time";
import { formatChefRole } from "@/lib/labels";

const MOST = 5;
/** An open shift further away than this is planning, not something that waits. */
const SOON_DAYS = 14;

export type Prepared = {
  /** The key somebody puts it away under. */
  key: string;
  /** Changes with the thing itself: then it comes back. */
  fingerprint: string;
  title: string;
  why: string;
  href: string;
};
/** `at`: with `begins` the moment it begins, otherwise since when it waits. */
type Found = Prepared & { at: Date; begins?: true };

const days = (from: Date, now: Date) => {
  const n = daysBetweenKeys(amsterdamDayKey(from), amsterdamDayKey(now));
  return n === 1 ? "1 dag" : `${n} dagen`;
};

function groupBy<T>(rows: T[], key: (row: T) => string): [T, ...T[]][] {
  const groups = new Map<string, [T, ...T[]]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return [...groups.values()];
}

/** Open for more than a day and nobody found yet. */
async function openShifts(now: Date): Promise<Found[]> {
  const until = addDaysToKey(amsterdamDayKey(now), SOON_DAYS);
  return (await findStaleOpenShifts(now))
    .filter((s) => amsterdamDayKey(s.startsAt) <= until)
    .map((s) => ({
      key: `open_shift:${s.shiftId}`,
      // Not the fingerprint the start page has for this key: put away here, it still shows there when it is near.
      fingerprint: `waits:${s.openSlots}:${s.startsAt.toISOString()}`,
      title: `${s.client} wacht nog op ${s.openSlots === 1 ? "een chef" : `${s.openSlots} chefs`} voor ${formatDutchDateTime(s.startsAt)}.`,
      // The watchdog writes the role with spaces.
      why: `Gevraagd: ${formatChefRole(s.role.replace(/ /g, "_"))}. De dienst staat al ${days(new Date(now.getTime() - s.openForHours * 3_600_000), now)} open.`,
      href: `/admin/business/shifts/${s.shiftId}`,
      at: s.startsAt,
      begins: true,
    }));
}

/** A chef on a shift for which a paper is no longer valid by then. */
async function papersTooOld(now: Date, above: ReadonlySet<string>): Promise<Found[]> {
  const today = amsterdamDayKey(now);
  const papers = (await papersOfBookedChefs(now)).filter(
    // What still has to run out stands in the signal about papers already.
    (p) => p.notValidAt && !(above.has("doc_expiring") && amsterdamDayKey(p.expiresAt) >= today),
  );
  return groupBy(papers, (p) => p.chefId).map((of) => {
    const at = new Date(Math.min(...of.map((p) => p.notValidAt!.getTime())));
    return {
      key: `paper:${of[0].chefId}`,
      // With the day of the shift: put away for one shift, it comes back for the next.
      fingerprint: `${amsterdamDayKey(at)}:${of.map((p) => `${p.docType}:${amsterdamDayKey(p.expiresAt)}`).sort().join()}`,
      title: `${of[0].chef} werkt op ${dayText(at, now)}, maar dan ${of.length === 1 ? "is een document" : "zijn documenten"} niet meer geldig.`,
      why: `Geldig: ${of.map((p) => `${DOCUMENT_LABELS[p.docType]} tot en met ${dayText(p.expiresAt, now)}`).sort().join(", ")}.`,
      href: `/admin/business/chefs/${of[0].chefId}`,
      at,
      begins: true,
    };
  });
}

/** Hours that hang at a client or a chef, one line for each of them. */
async function hangingHours(now: Date): Promise<Found[]> {
  return groupBy(await hoursThatHang(now), (h) => `${h.waitsFor}:${h.waitsFor === "client" ? h.clientId : h.chefId}`).map((of) => {
    const [oldest] = of;
    const client = oldest.waitsFor === "client";
    return {
      key: client ? `hours_unsigned:${oldest.clientId}` : `hours_not_sent:${oldest.chefId}`,
      fingerprint: `${of.length}:${of.at(-1)!.hoursId}`,
      title: `${client ? oldest.client : oldest.chef} heeft ${of.length === 1 ? "1 urenbriefje" : `${of.length} urenbriefjes`} nog niet ${
        client ? "getekend" : "ingediend"
      }.`,
      why: `${of.length === 1 ? "Het" : "Het oudste"} wacht ${days(oldest.since, now)}.`,
      href: `/admin/business/hours?filter=${client ? "wacht_op_klant" : "wacht_op_chef"}`,
      at: oldest.since,
    };
  });
}

/** A client who was not happy. A low mark from the office itself is no call to make. */
async function lowRatings(now: Date): Promise<Found[]> {
  return (await findLowRatings(now)).filter((r) => r.clientId).map((r) => ({
    key: `low_rating:${r.ratingId}`,
    fingerprint: String(r.stars),
    title: `${r.client ?? "Een klant"} gaf ${r.chef ?? "een chef"} ${r.stars === 1 ? "1 ster" : `${r.stars} sterren`}.`,
    why: `Dat was op ${dayText(r.createdAt, now)}. Bel de klant om te horen wat er niet goed ging.`,
    href: `/admin/business/clients/${r.clientId}`,
    at: r.createdAt,
  }));
}

export async function preparedWork(args: {
  userId: string;
  rights: ReadonlySet<string>;
  now: Date;
  /** The keys of the signals that stand on the same page, also of those somebody put away. */
  alreadyShown?: string[];
}): Promise<Prepared[]> {
  const { userId, rights, now } = args;
  const above = new Set(args.alreadyShown);
  // A shift has another key above when it is urgent; the id behind it is the same.
  const shiftsAbove = new Set(args.alreadyShown?.map((key) => key.split(":")[1]));
  const when = async (right: string, find: () => Promise<Found[]>) => (rights.has(right) ? find() : []);

  const [states, ...found] = await Promise.all([
    loadSignalStates(userId),
    when("shifts.read", async () => (await openShifts(now)).filter((s) => !shiftsAbove.has(s.key.split(":")[1]))),
    when("chefs.read", () => papersTooOld(now, above)),
    when("hours.read", () => hangingHours(now)),
    when("cockpit.read", () => lowRatings(now)),
    when("invoices.read", () => nightlyChecks(now)),
  ]);

  return found
    .flat()
    .filter((f) => !isSignalHidden(states.get(f.key), f.fingerprint, now))
    // What begins first, then what waits longest.
    .sort((a, b) => Number(!a.begins) - Number(!b.begins) || a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key))
    .slice(0, MOST)
    .map(({ key, fingerprint, title, why, href }) => ({ key, fingerprint, title, why, href }));
}
