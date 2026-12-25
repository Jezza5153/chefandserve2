/**
 * "Klaar voor jou": the few things that wait for this person now, each in one sentence. Worked out from
 * the database every time, so it is never old. No model takes part and nothing is stored.
 *
 * What somebody put away for himself (`dashboard-signal-state.ts`) stays away until it changes.
 */
import { papersOfBookedChefs } from "@/lib/ai/read-model/risks";
import { findLowRatings, findStaleOpenShifts } from "@/lib/ai/read-model/watchdog";
import { hoursToChase, lastAskedForData, mayAskAgain } from "@/lib/domain/chasing";
import { DOCUMENT_LABELS, ID_COPIES } from "@/lib/domain/chef-papers";
import { isSignalHidden, loadSignalStates } from "@/lib/domain/dashboard-signal-state";
import { dayText, nightlyChecks } from "@/lib/domain/nightly-checks";
import { chefsWhoCanLogIn, stillNeeded } from "@/lib/domain/profile-data-requests";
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
  /** What the assistant can prepare for it, in the words of the button. */
  does?: string;
};
/** What stands behind that button. It never goes to the browser. */
type Action = { does: string; right: string; tool: string; input: Record<string, unknown> };
/** `at`: with `begins` the moment it begins, otherwise since when it waits. */
type Found = Omit<Prepared, "does"> & { at: Date; begins?: true; action?: Action };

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

const NEW_ID = ["ID-vervaldatum", "ID-kopie"];
/**
 * Of an ID that ran out the chef can put a new one on their own page. When each of these chefs was last
 * asked for something, and what to prepare for whom.
 */
async function askForNewId(chefIds: string[], now: Date): Promise<[Map<string, Date>, Map<string, Action>]> {
  const [asked, canLogIn] = await Promise.all([lastAskedForData(chefIds), chefsWhoCanLogIn(chefIds)]);
  const due = chefIds.filter((id) => canLogIn.has(id) && mayAskAgain(asked.get(id), now));
  const actions = await Promise.all(
    due.map(async (chefId): Promise<[string, Action][]> => {
      const needed = await stillNeeded(chefId);
      const fields = NEW_ID.filter((field) => needed?.has(field));
      if (fields.length === 0) return [];
      const input = { chefId, fields, channel: "email" };
      return [[chefId, { does: "Vraag om nieuw ID-bewijs klaarzetten", right: "chefs.write", tool: "chefs.request_profile_data", input }]];
    }),
  );
  return [asked, new Map(actions.flat())];
}

/** A chef on a shift for which a paper is no longer valid by then. */
async function papersTooOld(now: Date, above: ReadonlySet<string>): Promise<Found[]> {
  const today = amsterdamDayKey(now);
  const papers = (await papersOfBookedChefs(now)).filter(
    // What still has to run out stands in the signal about papers already.
    (p) => p.notValidAt && !(above.has("doc_expiring") && amsterdamDayKey(p.expiresAt) >= today),
  );
  const [asked, toAsk] = await askForNewId([...new Set(papers.filter((p) => ID_COPIES.includes(p.docType)).map((p) => p.chefId))], now);
  return groupBy(papers, (p) => p.chefId).map((of) => {
    const { chefId } = of[0];
    const last = asked.get(chefId);
    const at = new Date(Math.min(...of.map((p) => p.notValidAt!.getTime())));
    return {
      key: `paper:${of[0].chefId}`,
      // With the day of the shift: put away for one shift, it comes back for the next.
      fingerprint: `${amsterdamDayKey(at)}:${of.map((p) => `${p.docType}:${amsterdamDayKey(p.expiresAt)}`).sort().join()}`,
      title: `${of[0].chef} werkt op ${dayText(at, now)}, maar dan ${of.length === 1 ? "is een document" : "zijn documenten"} niet meer geldig.`,
      why: `Geldig: ${of.map((p) => `${DOCUMENT_LABELS[p.docType]} tot en met ${dayText(p.expiresAt, now)}`).sort().join(", ")}.${
        last ? ` De chef is op ${dayText(last, now)} om nieuwe gegevens gevraagd.` : ""
      }`,
      href: `/admin/business/chefs/${of[0].chefId}`,
      at,
      begins: true,
      action: toAsk.get(chefId),
    };
  });
}

/**
 * Hours for which a client or a chef is due for a reminder, one line for each of them. Reminded
 * yesterday is not on the list, and neither is anybody while the job sends the reminders.
 */
async function hangingHours(now: Date): Promise<Found[]> {
  return groupBy(await hoursToChase(now), (h) => `${h.waitsFor}:${h.waitsFor === "client" ? h.clientId : h.chefId}`).map((of) => {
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
      // About the oldest one. Two mails to one person on the same day is one too many.
      action: { does: "Herinnering klaarzetten", right: "reminders.write", tool: "hours.send_reminder", input: { hoursId: oldest.hoursId } },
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

/** Everything that waits and that somebody with these rights may see. */
async function everything(rights: ReadonlySet<string>, now: Date, alreadyShown: string[] = []): Promise<Found[]> {
  const above = new Set(alreadyShown);
  // A shift has another key above when it is urgent; the id behind it is the same.
  const shiftsAbove = new Set(alreadyShown.map((key) => key.split(":")[1]));
  const when = async (right: string, find: () => Promise<Found[]>) => (rights.has(right) ? find() : []);
  const found = await Promise.all([
    when("shifts.read", async () => (await openShifts(now)).filter((s) => !shiftsAbove.has(s.key.split(":")[1]))),
    when("chefs.read", () => papersTooOld(now, above)),
    when("hours.read", () => hangingHours(now)),
    when("cockpit.read", () => lowRatings(now)),
    when("invoices.read", () => nightlyChecks(now)),
  ]);
  return found.flat();
}

export async function preparedWork(args: {
  userId: string;
  rights: ReadonlySet<string>;
  now: Date;
  /** The keys of the signals that stand on the same page, also of those somebody put away. */
  alreadyShown?: string[];
}): Promise<Prepared[]> {
  const { userId, rights, now, alreadyShown } = args;
  const [states, found] = await Promise.all([loadSignalStates(userId), everything(rights, now, alreadyShown)]);
  return found
    .filter((f) => !isSignalHidden(states.get(f.key), f.fingerprint, now))
    // What begins first, then what waits longest.
    .sort((a, b) => Number(!a.begins) - Number(!b.begins) || a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key))
    .slice(0, MOST)
    .map(({ key, fingerprint, title, why, href, action }) => ({
      ...{ key, fingerprint, title, why, href },
      ...(action && rights.has(action.right) && { does: action.does }),
    }));
}

/** What the button of this line stands for, worked out again. Null: no such line, or nothing to prepare. */
export async function preparedAction(args: { rights: ReadonlySet<string>; now: Date; key: string }) {
  const line = (await everything(args.rights, args.now)).find(({ key }) => key === args.key);
  if (!line?.action || !args.rights.has(line.action.right)) return null;
  const { does, tool, input } = line.action;
  return { key: line.key, title: line.title, why: line.why, does, tool, input };
}
