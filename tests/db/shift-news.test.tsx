/** Who hears what about a shift: everybody who has to know, and nobody else. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  chefs,
  clients,
  notifications,
  placementComments,
  placements,
  rolePermissions,
  shiftArrivalChecks,
  shifts,
  userRoles,
} from "@/lib/db/schema";
import { answerOffer, cancelPlacementByChef } from "@/lib/domain/chef-response";
import { CLIENT_NOTIFICATION_PREFS } from "@/lib/domain/client-recipients";
import { sendOfficeMessage } from "@/lib/domain/comments";
import { transitionPlacement } from "@/lib/domain/placement-transition";
import { proposePlacement } from "@/lib/domain/matching";
import { cancelShift } from "@/lib/domain/shift-cancel";
import { createShiftChangeRequest, decideShiftChangeRequest } from "@/lib/domain/shift-change-requests";
import { newsInWords, SHIFT_NEWS, type ShiftNewsEvent, type ShiftNewsReport } from "@/lib/domain/shift-news";
import { updateShift, type ChefChoice } from "@/lib/domain/shifts";
import { env } from "@/lib/env";
import { setPref } from "@/lib/integrations/prefs";

import { useDatabase } from "../_support/db";
import { makeUser, signIn } from "../_support/factories";
import { mails, mailService, onFetch } from "../_support/preload";
import { CHEF_RATE, crowd, newsSwitches, type Crowd } from "./_shift-crowd";

useDatabase();
afterEach(() => newsSwitches(false));

/** What somebody wrote or chose, and what must not get further than it should. */
const OWN_WORDS = "Buikgriep sinds vannacht";
const OFFICE_REASON = "Failliet verklaard";
const MESSAGE = "De keuken gaat om vijf uur open";

const move = async (c: Crowd, placementId: string, newStatus: "cancelled" | "rejected", noShow = false) => {
  const res = await transitionPlacement({ placementId, newStatus, actorUserId: c.planner.id, noShow });
  assert.ok(res.ok && res.changed);
  return res;
};
const answer = (c: Crowd, answerGiven: "accepted" | "rejected", declineReason?: string) =>
  answerOffer({
    chefUserId: c.chefs.asked.userId,
    placementId: c.chefs.asked.placementId,
    answer: answerGiven,
    declineReason,
    explanation: OWN_WORDS,
  });
const write = (c: Crowd, visibility: "chef_visible" | "client_visible" | "internal", body = MESSAGE) =>
  sendOfficeMessage({ placementId: c.chefs.booked.placementId, authorUserId: c.planner.id, visibility, body });

/** An hour later, with a lower rate as well. The client did not say yes to the rate of the chef. */
const moveAnHour = (c: Crowd, choice: ChefChoice) =>
  updateShift({
    shiftId: c.shift.id,
    actorUserId: c.planner.id,
    seenAt: c.shift.updatedAt,
    set: { startsAt: new Date(c.shift.startsAt.getTime() + 3600_000), chefRateCents: CHEF_RATE - 100 },
    chefs: { [c.chefs.yes.placementId]: choice, [c.chefs.booked.placementId]: choice },
  });

type Case = {
  happens: (c: Crowd) => Promise<unknown>;
  /** With the new messages switched off, as it goes out today, and with them on. */
  off: string[];
  on: string[];
};
/** Written out, not read from the table: an event that is added there does not compile without a case. */
const CASES: Record<ShiftNewsEvent, Case> = {
  chef_says_yes: { happens: (c) => answer(c, "accepted"), off: ["office bell"], on: ["office bell"] },
  chef_says_no: { happens: (c) => answer(c, "rejected", "te_ver"), off: ["office bell"], on: ["office bell"] },
  chef_cancels: {
    happens: (c) =>
      cancelPlacementByChef({
        chefUserId: c.chefs.booked.userId,
        placementId: c.chefs.booked.placementId,
        cancelReason: "ziek",
        explanation: OWN_WORDS,
      }),
    off: ["client bell", "client mail", "office bell", "office mail", "office push"],
    on: ["client bell", "client mail", "office bell", "office mail", "office push"],
  },
  chef_off: {
    happens: (c) => move(c, c.chefs.booked.placementId, "cancelled"),
    off: [],
    on: ["booked bell", "booked mail", "booked push", "client bell", "client mail"],
  },
  offer_withdrawn: {
    happens: (c) => move(c, c.chefs.asked.placementId, "rejected"),
    off: [],
    on: ["asked bell", "asked mail"],
  },
  chef_no_show: {
    happens: (c) => move(c, c.chefs.booked.placementId, "cancelled", true),
    off: [],
    on: ["client bell", "client mail"],
  },
  shift_cancelled: {
    happens: (c) => cancelShift({ shiftId: c.shift.id, reason: OFFICE_REASON, actorUserId: c.planner.id }),
    off: ["asked bell", "asked mail", "booked bell", "booked mail", "yes bell", "yes mail"],
    on: [
      "asked bell", "asked mail", "booked bell", "booked mail", "booked push", "client bell", "client mail",
      "yes bell", "yes mail", "yes push",
    ],
  },
  shift_cancelled_on_request: {
    happens: async (c) => {
      const asked = await createShiftChangeRequest({
        shiftId: c.shift.id,
        clientId: c.client.id,
        requestedBy: c.clientUser.id,
        kind: "cancel",
        reason: "Geen gasten",
        proposedChange: null,
      });
      assert.ok(asked.ok);
      await c.forget();
      const res = await decideShiftChangeRequest({
        requestId: asked.id,
        decidedBy: c.planner.id,
        decision: "approved",
        decisionNotes: OFFICE_REASON,
      });
      assert.ok(res.ok);
    },
    off: [
      "asked bell", "asked mail", "booked bell", "booked mail", "client bell", "client mail", "yes bell", "yes mail",
    ],
    on: [
      "asked bell", "asked mail", "booked bell", "booked mail", "booked push", "client bell", "client mail",
      "yes bell", "yes mail", "yes push",
    ],
  },
  shift_changed: {
    happens: async (c) => assert.ok((await moveAnHour(c, "agreed")).ok),
    off: [],
    on: ["asked bell", "asked mail", "booked bell", "booked mail", "client bell", "client mail", "yes bell", "yes mail"],
  },
  chef_asked_again: {
    // Not possible while the messages are off: nobody would tell the chef.
    happens: (c) => moveAnHour(c, "ask_again"),
    off: [],
    on: [
      "asked bell", "asked mail", "booked bell", "booked mail", "booked push", "client bell", "client mail",
      "yes bell", "yes mail", "yes push",
    ],
  },
  shift_changed_client: {
    happens: async (c) =>
      assert.ok(
        (await updateShift({ shiftId: c.shift.id, actorUserId: c.planner.id, seenAt: c.shift.updatedAt, set: { headcount: 3 } })).ok,
      ),
    off: [],
    on: ["client bell", "client mail"],
  },
  office_message_chef: { happens: (c) => write(c, "chef_visible"), off: [], on: ["booked bell", "booked push"] },
  office_message_client: { happens: (c) => write(c, "client_visible"), off: [], on: ["client bell", "client mail"] },
};

test("every event in the table has a case here", () => {
  assert.deepEqual(Object.keys(CASES).sort(), Object.keys(SHIFT_NEWS).sort());
});

for (const [event, { happens, off, on }] of Object.entries(CASES)) {
  for (const [state, expected] of [["off", off], ["on", on]] as const) {
    test(`${event}, new messages ${state}: exactly these people hear it, once`, async () => {
      newsSwitches(state === "on");
      const c = await crowd();
      await happens(c);
      assert.deepEqual(await c.heard(), [...expected].sort());
    });
  }

  test(`${event}: nobody reads what is not for them`, async () => {
    newsSwitches(true);
    const c = await crowd();
    await happens(c);
    // The office wrote the note to the request for the client as well.
    const reasons = event === "shift_cancelled_on_request" ? /Buikgriep|ziek\b/i : /Buikgriep|ziek\b|Failliet|Te ver|Reden/i;
    assert.doesNotMatch(await c.textFor("client"), reasons);
    for (const name of ["client", "office"]) assert.ok(!(await c.textFor(name)).includes("31,17"), `${name}: ${CHEF_RATE}`);
    assert.doesNotMatch(await c.pushes(), /Buikgriep|ziek\b|Failliet|Te ver|vijf uur/i, "a push is readable on a locked phone");
    assert.doesNotMatch(await c.textFor("asked"), /Failliet|geannuleerd/, "for a chef who was only asked nothing is cancelled");
    if (event === "office_message_client") {
      for (const name of Object.keys(c.chefs)) assert.equal(await c.textFor(name), "[[],[]]", name);
    }
  });
}

test("each switch opens only its own messages", async () => {
  const flags = env as Record<string, unknown>;
  let c: Crowd | undefined;
  const only = async (name: string) => {
    newsSwitches(false);
    flags[name] = "true";
    c = await crowd({}, c);
    await move(c, c.chefs.booked.placementId, "cancelled");
    const heard = await c.heard();
    await c.forget();
    return heard;
  };
  assert.deepEqual(await only("REPLACEMENT_HANDOVER_ENABLED"), ["booked bell", "booked push"]);
  assert.deepEqual(await only("SHIFT_NEWS_CHEF_ENABLED"), ["booked mail"]);
  assert.deepEqual(await only("SHIFT_NEWS_CLIENT_ENABLED"), ["client bell", "client mail"]);
});

test("one switch at a time, for a shift that is cancelled", async () => {
  const flags = env as Record<string, unknown>;
  const today = ["asked bell", "asked mail", "booked bell", "booked mail", "yes bell", "yes mail"];
  let c: Crowd | undefined;
  const only = async (name: string) => {
    newsSwitches(false);
    flags[name] = "true";
    c = await crowd({}, c);
    assert.ok((await cancelShift({ shiftId: c.shift.id, reason: OFFICE_REASON, actorUserId: c.planner.id })).ok);
    const heard = await c.heard();
    await c.forget();
    return heard;
  };
  assert.deepEqual(await only("SHIFT_NEWS_CHEF_ENABLED"), [...today, "booked push", "yes push"].sort());
  assert.deepEqual(await only("SHIFT_NEWS_CLIENT_ENABLED"), [...today, "client bell", "client mail"].sort());
  assert.deepEqual(await only("REPLACEMENT_HANDOVER_ENABLED"), today);
});

/* ----- the office ----------------------------------------------------------------- */

test("an answer about today or tomorrow reaches the phone of the office", async () => {
  const c = await crowd({ startsAt: new Date(Date.now() + 5 * 3600_000) });
  await answer(c, "rejected", "al_bezet");
  assert.deepEqual(await c.heard(), ["office bell", "office push"]);
  // The reason stays in the app: a phone shows this while it is locked.
  for (const part of ["asked Chef zegt nee", "Stel een andere chef voor"]) assert.ok((await c.pushes()).includes(part), part);
  assert.doesNotMatch(await c.pushes(), /Reden|al een andere|bezet/i);
});

test("a no to a shift that is over rings, without a phone going off or a chef to look for", async () => {
  const c = await crowd({ startsAt: new Date(Date.now() - 30 * 3600_000) });
  await answer(c, "rejected", "al_bezet");
  assert.deepEqual(await c.heard(), ["office bell"]);
  const text = await c.textFor("office");
  assert.match(text, /asked Chef zegt nee/);
  assert.doesNotMatch(text, /Stel een andere chef voor/);
});

test("everybody who plans hears the answer of a chef, and somebody without that right does not", async () => {
  const c = await crowd();
  const [{ roleId }] = (await db.select().from(userRoles)) as [typeof userRoles.$inferSelect];
  const second = await makeUser({ status: "active" });
  await db.insert(userRoles).values({ userId: second.id, roleId });
  await signIn({ role: "reader", grants: [] });
  await answer(c, "accepted");
  const rang = (await db.select().from(notifications)).map((n) => n.userId);
  assert.deepEqual(rang.sort(), [c.planner.id, second.id].sort());
});

test("a planner who switched these messages off does not hear it, and the others still do", async () => {
  const c = await crowd();
  const [{ roleId }] = (await db.select().from(userRoles)) as [typeof userRoles.$inferSelect];
  const second = await makeUser({ status: "active" });
  await db.insert(userRoles).values({ userId: second.id, roleId });
  await setPref({ userId: c.planner.id, eventKey: "shift_alert", enabled: false });
  await answer(c, "accepted");
  assert.deepEqual((await db.select().from(notifications)).map((n) => n.userId), [second.id]);
});

test("when nobody has the right to plan, whoever hears about shifts hears the answer", async () => {
  const c = await crowd();
  await db.delete(rolePermissions);
  await answer(c, "accepted");
  assert.deepEqual(await c.heard(), ["office bell"]);
});

test("the office reads who, what and when, and the reason the chef chose", async () => {
  const c = await crowd({ startsAt: new Date("2099-06-30T22:30:00Z"), endsAt: new Date("2099-07-01T04:00:00Z") });
  await answer(c, "rejected", "al_bezet");
  const text = await c.textFor("office");
  assert.match(text, new RegExp(`asked Chef zegt nee: Sous-chef bij ${c.client.companyName}`));
  assert.match(text, /woensdag 1 juli, 00:30–06:00/);
  assert.match(text, /Reden: [^"]+\. Stel een andere chef voor\./);
  assert.ok(!text.includes(OWN_WORDS) && !text.includes("al_bezet"));
});

test("a reason that is not on the list counts as none", async () => {
  const c = await crowd();
  assert.deepEqual(await answer(c, "rejected", "<b>zelf bedacht</b>"), { ok: true });
  const [row] = await db.select().from(placements).where(eq(placements.id, c.chefs.asked.placementId));
  assert.deepEqual([row!.status, row!.declineReason], ["rejected", null]);
  const text = await c.textFor("office");
  assert.match(text, /Geen reden gekozen/);
  assert.doesNotMatch(text, /zelf bedacht/);
});

/* ----- a chef is taken off ------------------------------------------------------- */

test("the client hears whether somebody else is needed", async () => {
  newsSwitches(true);
  const c = await crowd({ headcount: 1 });
  await move(c, c.chefs.booked.placementId, "cancelled");
  assert.match(await c.textFor("client"), /We zoeken meteen een vervanger/);

  await db.update(placements).set({ status: "confirmed" }).where(eq(placements.shiftId, c.shift.id));
  await c.forget();
  await move(c, c.chefs.booked.placementId, "cancelled");
  const enough = await c.textFor("client");
  assert.match(enough, /genoeg andere chefs/);
  assert.doesNotMatch(enough, /vervanger|vervanging/);
});

test("taken off, booked again and taken off again on one day: two messages", async () => {
  newsSwitches(true);
  const c = await crowd();
  const { placementId, chef } = c.chefs.booked;
  await move(c, placementId, "cancelled");
  const again = await proposePlacement(c.shift.id, chef.id, { proposedBy: c.planner.id });
  assert.equal(again.status, "proposed");
  const booked = await transitionPlacement({ placementId, newStatus: "confirmed", actorUserId: c.planner.id });
  assert.ok(booked.ok);
  await move(c, placementId, "cancelled");
  // A second click changes nothing, so it is no news.
  const late = await transitionPlacement({ placementId, newStatus: "cancelled", actorUserId: c.planner.id });
  assert.deepEqual(late, { ok: true, changed: false });

  const off = mails.filter((m) => m.to.includes(chef.email!) && /niet meer op deze dienst/.test(m.subject));
  assert.equal(off.length, 2);
  assert.equal(mails.filter((m) => m.to.includes(c.client.email!) && /niet meer beschikbaar/.test(m.subject)).length, 2);
});

test("after the end of the shift nobody is told to stay away", async () => {
  newsSwitches(true);
  const c = await crowd({ startsAt: new Date(Date.now() - 30 * 3600_000) });
  await move(c, c.chefs.booked.placementId, "cancelled");
  await move(c, c.chefs.asked.placementId, "rejected");
  assert.deepEqual(await c.heard(), []);
});

test("the arrival of a chef who is taken off is no longer watched, whatever the switches are", async () => {
  const c = await crowd();
  const { chef, placementId } = c.chefs.booked;
  await db.insert(shiftArrivalChecks).values({ shiftId: c.shift.id, chefId: chef.id, status: "monitoring" });
  await move(c, placementId, "cancelled");
  assert.equal((await db.select().from(shiftArrivalChecks))[0]!.status, "stopped");
});

/* ----- a message of the office ---------------------------------------------------- */

test("an internal note goes to nobody", async () => {
  newsSwitches(true);
  const c = await crowd();
  const res = await write(c, "internal");
  assert.deepEqual(res.ok && res.news, { told: [], notTold: [] });
  assert.deepEqual(await c.heard(), []);
  assert.equal(await db.$count(placementComments), 1);
});

test("a client reads the message in the mail, and cannot switch that mail off", async () => {
  newsSwitches(true);
  const c = await crowd();
  for (const { event } of CLIENT_NOTIFICATION_PREFS) {
    await setPref({ userId: c.clientUser.id, eventKey: event, enabled: false });
  }
  await write(c, "client_visible");
  assert.ok((await c.textFor("client")).includes(MESSAGE));
  assert.equal(mails.filter((m) => m.to.includes(c.client.email!)).length, 1);
});

test("a chef who is not on the shift any more gets no message, and the office reads that", async () => {
  newsSwitches(true);
  const c = await crowd();
  const res = await sendOfficeMessage({
    placementId: c.chefs.dropped.placementId,
    authorUserId: c.planner.id,
    visibility: "chef_visible",
    body: MESSAGE,
  });
  assert.ok(res.ok);
  assert.equal(newsInWords(res.news), "Geen bericht gestuurd aan dropped Chef (staat niet (meer) op deze dienst). Bel zelf.");
  assert.deepEqual(await c.heard(), []);
});

test("a message about a concept waits: neither the client nor the chef can open it yet", async () => {
  newsSwitches(true);
  const c = await crowd();
  const about = (visibility: "client_visible" | "chef_visible") =>
    sendOfficeMessage({
      placementId: c.chefs.draft.placementId,
      authorUserId: c.planner.id,
      visibility,
      body: MESSAGE,
    });
  const [toClient, toChef] = [await about("client_visible"), await about("chef_visible")];
  assert.ok(toClient.ok && toChef.ok);
  assert.equal(
    newsInWords(toClient.news),
    `Geen bericht gestuurd aan ${c.client.companyName} (ziet een concept nog niet). Bel zelf.`,
  );
  assert.equal(newsInWords(toChef.news), "Geen bericht gestuurd aan draft Chef (ziet een concept nog niet). Bel zelf.");
  assert.deepEqual(await c.heard(), []);
});

/* ----- what the person at the screen reads ----------------------------------------- */

test("the report says who knows it and who does not, and why", async () => {
  newsSwitches(true);
  const c = await crowd();
  await db.update(chefs).set({ email: null }).where(eq(chefs.id, c.chefs.yes.chef.id));
  const res = await cancelShift({ shiftId: c.shift.id, reason: null, actorUserId: c.planner.id });
  assert.ok(res.ok);
  const words = newsInWords(res.news);
  assert.match(words, /^Bericht gestuurd aan (asked Chef|booked Chef), (asked Chef|booked Chef), Hotel \d+\./);
  assert.match(words, /Geen bericht gestuurd aan yes Chef \(geen mailadres bekend\)\. Bel zelf\.$/);
});

test("with the switch off the office reads that the client does not know it", async () => {
  const c = await crowd();
  const res = await move(c, c.chefs.booked.placementId, "cancelled");
  assert.equal(
    newsInWords(res.news!),
    `Geen bericht gestuurd aan booked Chef (krijgt hiervan geen automatisch bericht), ${c.client.companyName} (krijgt hiervan geen automatisch bericht). Bel zelf.`,
  );
});

test("a mail that fails for one person does not stop the rest, and undoes nothing", async () => {
  newsSwitches(true);
  const c = await crowd();
  mailService.refuse = "limit";
  const res = await cancelShift({ shiftId: c.shift.id, reason: null, actorUserId: c.planner.id });
  assert.ok(res.ok);
  assert.equal((await db.select().from(shifts))[0]!.status, "cancelled");
  assert.deepEqual(res.news.told, []);
  assert.deepEqual(
    res.news.notTold.map((p) => [p.name, p.why]).sort(),
    [["asked Chef", "failed"], ["booked Chef", "failed"], [c.client.companyName, "failed"], ["yes Chef", "failed"]].sort(),
  );
  // The bell is another road.
  assert.ok((await c.heard()).includes("booked bell"));
});

test("when the client cannot be looked up, the office still hears that the chef cannot come", async () => {
  const c = await crowd();
  const restore = onFetch((_url, init) =>
    /select \\?"email\\?", \\?"billing_email/.test(String(init?.body))
      ? Promise.resolve(Response.json({ message: "down" }, { status: 400 }))
      : undefined,
  );
  try {
    await CASES.chef_cancels.happens(c);
  } finally {
    restore();
  }
  assert.deepEqual(await c.heard(), ["client bell", "office bell", "office mail", "office push"]);
  assert.match(await c.textFor("office"), /de klant heeft geen mail gekregen\. Bel de klant zelf/);
});

test("a mail that went to the test mailbox does not count as told", async (t) => {
  newsSwitches(true);
  const c = await crowd();
  t.after(() => void delete process.env.MAIL_REDIRECT_TO);
  process.env.MAIL_REDIRECT_TO = "test@test.invalid";
  const res = await move(c, c.chefs.booked.placementId, "cancelled");
  assert.ok(mails.length > 0 && mails.every((m) => m.to.join() === "test@test.invalid"));
  assert.deepEqual(res.news!.told, []);
  assert.deepEqual(res.news!.notTold.map((p) => p.why), ["held_back", "held_back"]);
});

test("a chef without a login still gets the mail", async () => {
  newsSwitches(true);
  const c = await crowd();
  await db.update(chefs).set({ userId: null }).where(eq(chefs.id, c.chefs.booked.chef.id));
  const res = await move(c, c.chefs.booked.placementId, "cancelled");
  assert.deepEqual(res.news!.notTold, []);
  assert.deepEqual((await c.heard()).filter((line) => line.startsWith("booked")), ["booked mail"]);
});

test("a message to a chef without a login reaches nobody, and the office reads that", async () => {
  newsSwitches(true);
  const c = await crowd();
  await db.update(chefs).set({ userId: null }).where(eq(chefs.id, c.chefs.booked.chef.id));
  const res = await write(c, "chef_visible");
  assert.ok(res.ok);
  assert.equal(newsInWords(res.news), "Geen bericht gestuurd aan booked Chef (heeft geen login). Bel zelf.");
});

test("a client without a mail address or a login is named, not forgotten", async () => {
  newsSwitches(true);
  const c = await crowd();
  await db.update(clients).set({ email: null, userId: null }).where(eq(clients.id, c.client.id));
  const res = await move(c, c.chefs.booked.placementId, "cancelled");
  const report = res.news as ShiftNewsReport;
  assert.deepEqual(report.notTold.map((p) => [p.kind, p.why]), [["client", "no_address"]]);
});
