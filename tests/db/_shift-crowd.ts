/** Shared by the tests about news: a shift with everybody around it, and who heard something. */
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { integrationOutbox, notifications, placements, type shifts, type users } from "@/lib/db/schema";
import { env } from "@/lib/env";

import { makeChef, makeClient, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { mails } from "../_support/preload";

const flags = env as Record<string, unknown>;
const NEWS_SWITCHES = ["SHIFT_NEWS_CHEF_ENABLED", "SHIFT_NEWS_CLIENT_ENABLED", "REPLACEMENT_HANDOVER_ENABLED"];
export function newsSwitches(on: boolean): void {
  for (const name of NEWS_SWITCHES) flags[name] = on ? "true" : undefined;
}

type User = typeof users.$inferSelect;
const HOUR = 3600_000;
export const CHEF_RATE = 3117;

/**
 * A planner who is logged in, a client, and a shift in three days with a chef in every stage:
 * `draft` (does not know it), `asked`, `yes`, `booked`, `dropped` (cancelled before) and `no`.
 * All of them have a mail address and a login, so nobody is left out by accident.
 * A second crowd in one test takes the first one, for the same planner.
 */
export async function crowd(shiftValues: Partial<typeof shifts.$inferInsert> = {}, before?: { planner: User }) {
  const planner = before?.planner ?? (await signIn({ role: "owner" }));
  const people = new Map([[planner.id, "office"]]);
  const addresses = new Map<string, string>();

  const clientUser = await makeUser({ kind: "client" });
  const client = await makeClient({ userId: clientUser.id, contactName: "Contact Persoon" });
  people.set(clientUser.id, "client");
  addresses.set(client.email!, "client");
  const startsAt = shiftValues.startsAt ?? new Date(Date.now() + 72 * HOUR);
  const shift = await makeShift({
    clientId: client.id,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 8 * HOUR),
    headcount: 2,
    chefRateCents: CHEF_RATE,
    ...shiftValues,
  });

  const add = async (name: string, status: (typeof placements.$inferInsert)["status"]) => {
    const user = await makeUser({ kind: "chef" });
    const chef = await makeChef({ userId: user.id, fullName: `${name} Chef`, vakniveau: "sous_chef" });
    people.set(user.id, name);
    addresses.set(chef.email!, name);
    const everConfirmed = status === "confirmed" || status === "cancelled" ? { confirmedAt: new Date() } : {};
    const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status, ...everConfirmed });
    return { chef, userId: user.id, placementId: placement.id };
  };
  const chefs = {
    draft: await add("draft", "draft"),
    asked: await add("asked", "proposed"),
    yes: await add("yes", "accepted"),
    booked: await add("booked", "confirmed"),
    dropped: await add("dropped", "cancelled"),
    no: await add("no", "rejected"),
  };

  /** "asked mail", "client bell", "office push": one line per message, sorted. */
  const heard = async () => {
    const push = (await db.select().from(integrationOutbox)).filter((o) => o.provider === "web_push");
    return [
      ...mails.flatMap((m) => m.to.map((address) => `${addresses.get(address) ?? "office"} mail`)),
      ...(await db.select().from(notifications)).map((n) => `${people.get(n.userId) ?? n.userId} bell`),
      ...push.map((o) => `${people.get((o.payloadJson as { userId: string }).userId)} push`),
    ].sort();
  };
  /** Everything somebody can read about it, in one text. */
  const textFor = async (name: string) => {
    const ids = [...people].filter(([, n]) => n === name).map(([id]) => id);
    const bells = (await db.select().from(notifications)).filter((n) => ids.includes(n.userId));
    const letters = mails.filter((m) => m.to.some((address) => (addresses.get(address) ?? "office") === name));
    return JSON.stringify([bells.map((n) => [n.title, n.body]), letters.map((m) => [m.subject, m.html])]);
  };
  const pushes = async () =>
    JSON.stringify((await db.select().from(integrationOutbox)).filter((o) => o.provider === "web_push").map((o) => o.payloadJson));
  const forget = async () => {
    mails.length = 0;
    await db.delete(notifications);
    await db.delete(integrationOutbox);
  };
  const statusOf = async (placementId: string) =>
    (await db.select().from(placements).where(eq(placements.id, placementId)))[0]!.status;

  return { planner, client, clientUser, shift, chefs, heard, textFor, pushes, forget, statusOf };
}
export type Crowd = Awaited<ReturnType<typeof crowd>>;
