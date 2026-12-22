/** The page of one shift, as the chef sees it. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import ChefShiftDetailPage from "@/app/(chef)/chef/shifts/[placementId]/page";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, signIn } from "../_support/factories";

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
});
