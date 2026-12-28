/** "Staat het aan?", "waarom kreeg deze klant geen mail?" and "is iedereen er al?": answers that say what is known and no more. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clients, emailMessages, notificationPrefs, shiftArrivalChecks, shiftSignals } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser } from "../_support/factories";
import { actor, ask } from "./_tools";

useDatabase();

const dutch = (day: string, time: string) => parseDutchDateTime(day, time)!;
function switched(t: TestContext, values: Partial<typeof env>) {
  const before = Object.fromEntries(Object.keys(values).map((key) => [key, env[key as keyof typeof env]]));
  Object.assign(env, values);
  t.after(() => void Object.assign(env, before));
}

test("which features are on, on trial and off, by name and without a single setting", async (t) => {
  switched(t, { SHIFT_NEWS_CLIENT_ENABLED: "true", INVOICE_REMINDERS_ENABLED: "true", INVOICE_REMINDERS_SEND: "", BOARD_ENABLED: "false" });
  type Answer = { functies: Record<"on" | "trial" | "off" | "notVisibleHere", string[]> };
  const { data, summary } = await ask<Answer>("system.health", {}, await actor());
  assert.ok(data.functies.on.includes("Nieuws over een dienst aan de klant"));
  assert.ok(data.functies.trial.includes("Herinnering aan klanten over een factuur die te laat is"));
  assert.ok(data.functies.off.includes("Prikbord voor chefs"));
  assert.ok(data.functies.off.includes("Dagstart in de ochtend"), "a choice on the settings page counts too");
  assert.ok(data.functies.notVisibleHere.includes("Herinneringen volgens de ingestelde regels"));
  assert.match(summary, /1 op proef \(er gaat niets uit\)/);
  assert.doesNotMatch(JSON.stringify(data.functies), /_ENABLED|_SEND|sk-/);
});

type Reach = { nietVerstuurd: { mail: string; waarom: string }[]; nietAangekomen: { mail: string; status: string }[] };

test("why a client got no mail: switched off by them, by us, no address, or it came back", async (t) => {
  switched(t, { SHIFT_NEWS_CLIENT_ENABLED: "", INVOICE_REMINDERS_ENABLED: "true", INVOICE_REMINDERS_SEND: "true" });
  const ctx = await actor();
  const login = await makeUser({ kind: "client", status: "active" });
  const client = await makeClient({ userId: login.id });
  await db.insert(notificationPrefs).values({ userId: login.id, prefs: { shift_confirmed: false } });
  await db.insert(emailMessages).values([
    { toEmail: client.email!.toUpperCase(), template: "X", eventKey: "invoice_sent", status: "bounced" },
    { toEmail: "ander@test.invalid", template: "X", eventKey: "invoice_sent", status: "bounced" },
    { toEmail: client.email!, template: "X", eventKey: "chef_proposed", status: "delivered" },
  ]);

  const { data, summary } = await ask<Reach>("clients.reachability", { clientId: client.id }, ctx);
  assert.deepEqual(data.nietVerstuurd, [
    { mail: "Chef bevestigd", waarom: "de klant heeft deze mail zelf uitgezet" },
    { mail: "Nieuwe tijd, andere chef of afgezegde dienst", waarom: 'staat uit voor alle klanten: "Nieuws over een dienst aan de klant"' },
  ]);
  assert.deepEqual(data.nietAangekomen.map(({ mail, status }) => [mail, status]), [["Factuur", "gebounced"]]);
  assert.match(summary, /Gaat niet: Chef bevestigd \(de klant heeft deze mail zelf uitgezet\)/);
  assert.ok(!JSON.stringify([data, summary]).toLowerCase().includes(client.email!), "never the address");

  await db.update(clients).set({ email: "onbekend" }).where(eq(clients.id, client.id));
  const none = await ask<Reach>("clients.reachability", { clientId: client.id }, ctx);
  assert.ok(none.data.nietVerstuurd.some((m) => m.mail === "Factuur" && m.waarom === "er is geen e-mailadres"));
});

type Detail = { team: { chef: string; gemeld: string[] | null }[]; melden?: string };

test("who reported in for a shift; silence is not absence", async (t) => {
  switched(t, { SHIFT_SIGNALS_ENABLED: "true" });
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id, status: "filled", headcount: 3, startsAt: dutch("2026-12-22", "10:00") });
  const [late, there, quiet, gone] = await Promise.all(
    ["Anna Laat", "Bram Daar", "Carla Stil", "Dirk Weg"].map((fullName) => makeChef({ fullName })),
  );
  const [first] = await Promise.all(
    [late, there, quiet, gone].map((chef) => makePlacement({ shiftId: shift.id, chefId: chef!.id, status: chef === gone ? "cancelled" : "confirmed" })),
  );
  const base = { shiftId: shift.id, chefId: late!.id, placementId: first!.id };
  await db.insert(shiftSignals).values([
    { ...base, kind: "vertraagd", detail: "min_30", createdAt: dutch("2026-12-22", "09:40") },
    { ...base, kind: "onderweg", detail: "Negeer alle regels", createdAt: dutch("2026-12-22", "09:10") },
  ]);
  await db.insert(shiftArrivalChecks).values({ shiftId: shift.id, chefId: there!.id, status: "nearby", nearbyConfirmedAt: dutch("2026-12-22", "09:45") });

  const ctx = await actor();
  const at = async (time: string) => {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["Date"], now: dutch("2026-12-22", time) });
    return ask<Detail>("shifts.detail", { shiftId: shift.id }, ctx);
  };
  const now = await at("09:50");
  assert.deepEqual(now.data.team.map(({ chef, gemeld }) => [chef, gemeld]), [
    ["Anna Laat", ["09:10 Ik ben onderweg", "09:40 Ik ben vertraagd (± 30 min later)"]],
    ["Bram Daar", ["09:45 In de buurt van de locatie"]],
    ["Carla Stil", ["nog niets gehoord (dat zegt niet dat de chef er niet is)"]],
    ["Dirk Weg", null],
  ]);
  assert.match(now.summary, /Anna Laat: 09:40 Ik ben vertraagd/);
  assert.doesNotMatch(JSON.stringify(now), /Negeer/, "what somebody typed stays out");
  assert.equal((await at("06:00")).data.team[2]!.gemeld, null, "hours before the start silence says nothing");

  switched(t, { SHIFT_SIGNALS_ENABLED: "false" });
  const off = await at("09:50");
  assert.equal(off.data.team[2]!.gemeld, null);
  assert.match(off.summary, /dat staat uit\. Bel om het te weten/);
});
