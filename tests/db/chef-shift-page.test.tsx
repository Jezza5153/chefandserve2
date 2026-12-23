/** The page of one shift, as the chef sees it. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";

import ChefShiftDetailPage from "@/app/(chef)/chef/shifts/[placementId]/page";
import { db } from "@/lib/db/client";
import { placements, shiftSignals } from "@/lib/db/schema";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeJob, makePlacement, makeShift, redirectOf, signIn } from "../_support/factories";
import { actionOf, chefLogin } from "./_chef-portal";

useDatabase();

type Offer = { status?: "draft" | "proposed" | "confirmed"; expiresAt?: Date; startsAt?: Date };
async function show(v: Offer, error?: string) {
  const user = await signIn({ user: { kind: "chef" } });
  const chef = await makeChef({ userId: user.id });
  const shift = await makeShift({
    clientId: (await makeClient()).id,
    startsAt: v.startsAt ?? new Date(Date.now() + 24 * 3600_000),
    notes: "Alleen voor kantoor",
  });
  const p = await makePlacement({
    shiftId: shift.id,
    chefId: chef.id,
    status: v.status ?? "proposed",
    expiresAt: v.expiresAt ?? new Date(Date.now() + 3600_000),
  });
  const page = await ChefShiftDetailPage({
    params: Promise.resolve({ placementId: p.id }),
    searchParams: Promise.resolve({ error }),
  });
  return renderToStaticMarkup(page);
}
const ACCEPT = /name="decision" value="accepted"/;

test("a draft of the office does not exist for the chef", async () => {
  await assert.rejects(show({ status: "draft" }), (e: { digest?: string }) => /404|NOT_FOUND/.test(e.digest ?? ""));
});

test("an open offer can be accepted", async () => {
  const html = await show({});
  assert.match(html, ACCEPT);
  assert.doesNotMatch(html, /Alleen voor kantoor/);
});

test("an offer that is too late says so once, and what to do", async () => {
  const html = await show({ expiresAt: new Date(Date.now() - 1000) }, "expired");
  assert.doesNotMatch(html, ACCEPT);
  assert.equal(html.match(/De reactietijd voor dit aanbod is voorbij/g)!.length, 1);
  assert.match(html, /Niet beschikbaar/);
});

test("a shift that has started cannot be accepted", async () => {
  const html = await show({ startsAt: new Date(Date.now() - 3600_000) });
  assert.doesNotMatch(html, ACCEPT);
  assert.match(html, /al begonnen of voorbij/);
});

test("a refused yes is explained", async () => {
  assert.match(await show({}, "overlap"), /Je hebt al een dienst op dit tijdstip/);
  assert.match(await show({}, "full"), /door een andere chef ingevuld/);
  assert.match(await show({}, "working-time"), /werk je te lang of krijg je te weinig rust volgens de wet\..*Kantoor weet dat je wilde/);
});

test("a message that could not be passed on is not called sent", async (t) => {
  const settings = env as Record<string, unknown>;
  const was = settings.SHIFT_SIGNALS_ENABLED;
  t.after(() => void (settings.SHIFT_SIGNALS_ENABLED = was));
  settings.SHIFT_SIGNALS_ENABLED = "true";
  const { chef } = await chefLogin();
  const { placement } = await makeJob({ placement: { chefId: chef.id } });
  const open = (query: Record<string, string> = {}) =>
    ChefShiftDetailPage({ params: Promise.resolve({ placementId: placement.id }), searchParams: Promise.resolve(query) });
  const send = actionOf(await open(), { prop: "recordAction" });
  const late = () => {
    const form = new FormData();
    form.set("placementId", placement.id);
    form.set("kind", "onderweg");
    return redirectOf(send(form));
  };
  const read = async (address: string) =>
    renderToStaticMarkup(await open(Object.fromEntries(new URL(address, "https://x.test").searchParams)));
  const REFUSED = /Status is in de tussentijd veranderd/;
  assert.doesNotMatch(await read(await late()), REFUSED);
  // The office cancels while the page is still open.
  await db.update(placements).set({ status: "cancelled" }).where(eq(placements.id, placement.id));
  assert.match(await read(await late()), REFUSED);
  assert.equal(await db.$count(shiftSignals), 1);
});
