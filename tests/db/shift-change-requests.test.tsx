/** A client asks to change or cancel a shift; the office decides. Who hears what, and what really changes. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";

import InboxPage from "@/app/(admin)/admin/business/inbox/page";
import { db } from "@/lib/db/client";
import { clientShiftChangeRequests, notifications, placements, shifts } from "@/lib/db/schema";
import { createShiftChangeRequest, decideShiftChangeRequest } from "@/lib/domain/shift-change-requests";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";

useDatabase();

const HOUR = 3600_000;
type Kind = "change" | "cancel";

const words = (html: string) =>
  html
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
const mailsTo = (address: string) => mails.filter((m) => m.to.includes(address));
const bellsOf = (userId: string) => db.select().from(notifications).where(eq(notifications.userId, userId));

async function setup(startsAt?: Date) {
  const office = await makeUser();
  const clientUser = await makeUser({ kind: "client" });
  const client = await makeClient({ userId: clientUser.id });
  const shift = await makeShift({ clientId: client.id, status: "filled", ...(startsAt ? { startsAt } : {}) });
  const ask = (kind: Kind) =>
    createShiftChangeRequest({
      shiftId: shift.id,
      clientId: client.id,
      requestedBy: clientUser.id,
      kind,
      reason: "Het evenement is verschoven",
      proposedChange: kind === "change" ? { topic: "datetime" } : null,
    });
  const decide = async (kind: Kind, decision: "approved" | "rejected", decisionNotes?: string) => {
    const asked = await ask(kind);
    assert.ok(asked.ok);
    return decideShiftChangeRequest({ requestId: asked.id, decidedBy: office.id, decision, decisionNotes });
  };
  const addChef = async (status: (typeof placements.$inferInsert)["status"], confirmedAt?: Date) => {
    const user = await makeUser({ kind: "chef" });
    const chef = await makeChef({ userId: user.id });
    await makePlacement({ shiftId: shift.id, chefId: chef.id, status, confirmedAt });
    return { email: chef.email!, userId: user.id };
  };
  const readShift = async () => (await db.select().from(shifts).where(eq(shifts.id, shift.id)))[0]!;
  return { client, clientUser, shift, ask, decide, addChef, readShift };
}

test("agreeing to a change promises nothing that did not happen", async () => {
  const s = await setup();
  const chef = await s.addChef("confirmed", new Date());
  const before = await s.readShift();
  assert.ok((await s.decide("change", "approved", "We bellen je zo")).ok);

  assert.deepEqual(await s.readShift(), before);
  assert.equal(mailsTo(chef.email).length, 0);

  const [mail] = mailsTo(s.client.email!);
  const [bell] = await bellsOf(s.clientUser.id);
  for (const text of [`${mail!.subject} ${words(mail!.html)}`, `${bell!.title} ${bell!.body}`]) {
    assert.doesNotMatch(text, /doorgevoerd/i);
    assert.match(text, /akkoord/i);
    assert.match(text, /wij passen het aan/i);
    assert.match(text, /tot die tijd blijft de dienst staan/i);
    assert.match(text, /We bellen je zo/);
  }
});

test("an approved cancellation is real, and says so", async () => {
  const s = await setup();
  assert.ok((await s.decide("cancel", "approved")).ok);
  assert.equal((await s.readShift()).status, "cancelled");
  const [mail] = mailsTo(s.client.email!);
  assert.equal(mail!.subject, "Annulering doorgevoerd");
  assert.equal((await bellsOf(s.clientUser.id))[0]!.title, "Je annulering is doorgevoerd");
});

test("a refused request leaves the shift and the chefs alone", async () => {
  for (const kind of ["change", "cancel"] as const) {
    const s = await setup();
    const chef = await s.addChef("confirmed", new Date());
    assert.ok((await s.decide(kind, "rejected")).ok);
    assert.equal((await s.readShift()).status, "filled");
    assert.match(mailsTo(s.client.email!)[0]!.subject, /niet doorgevoerd/);
    assert.equal(mailsTo(chef.email).length, 0);
  }
});

test("every chef who was asked, accepted or was confirmed hears that the shift is off", async () => {
  const s = await setup();
  const asked = await s.addChef("proposed");
  const accepted = await s.addChef("accepted");
  const confirmed = await s.addChef("confirmed", new Date());
  assert.ok((await s.decide("cancel", "approved", "Keuken dicht")).ok);

  for (const chef of [accepted, confirmed]) {
    const [mail, ...more] = mailsTo(chef.email);
    assert.equal(more.length, 0);
    assert.match(mail!.subject, /Shift geannuleerd/);
    assert.match(words(mail!.html), /Reden: Keuken dicht/);
    assert.match((await bellsOf(chef.userId))[0]!.title, /Shift geannuleerd/);
  }
  const [mail] = mailsTo(asked.email);
  assert.match(mail!.subject, /gaat niet door/);
  assert.match(words(mail!.html), /Deze dienst gaat niet door\. Je hoeft niets te doen\./);
  assert.doesNotMatch(words(mail!.html), /Keuken dicht|geannuleerd/);
  assert.match((await bellsOf(asked.userId))[0]!.title, /gaat niet door/);
});

test("chefs who had nothing to do with the shift any more hear nothing", async () => {
  const s = await setup();
  const others = [
    await s.addChef("draft"),
    await s.addChef("rejected"),
    // Was confirmed once and cancelled before the client asked.
    await s.addChef("cancelled", new Date(Date.now() - 48 * HOUR)),
  ];
  assert.ok((await s.decide("cancel", "approved")).ok);
  for (const chef of others) {
    assert.equal(mailsTo(chef.email).length, 0);
    assert.equal((await bellsOf(chef.userId)).length, 0);
  }
});

test("a mail service that refuses does not stop the cancellation or the bells", async () => {
  const s = await setup();
  const chef = await s.addChef("accepted");
  const asked = await s.ask("cancel");
  assert.ok(asked.ok);
  mailService.refuse = "limit";
  assert.ok((await decideShiftChangeRequest({ requestId: asked.id, decidedBy: s.clientUser.id, decision: "approved" })).ok);
  assert.equal((await s.readShift()).status, "cancelled");
  assert.equal((await bellsOf(chef.userId)).length, 1);
});

test("a shift that has begun or is over can no longer be changed or cancelled by request", async () => {
  for (const hoursAgo of [0.1, 30]) {
    const s = await setup(new Date(Date.now() - hoursAgo * HOUR));
    for (const kind of ["change", "cancel"] as const) {
      assert.deepEqual(await s.ask(kind), { ok: false, error: "closed" });
    }
    assert.equal((await db.select().from(clientShiftChangeRequests)).length, 0);
    assert.equal(mails.length, 0);
  }
});

test("a cancelled shift takes no more requests, also from a page that was still open", async () => {
  const s = await setup();
  await db.update(shifts).set({ status: "cancelled" }).where(eq(shifts.id, s.shift.id));
  assert.deepEqual(await s.ask("change"), { ok: false, error: "closed" });
  assert.equal(mails.length, 0);
});

test("a cancel request that is still open when the shift begins no longer cancels the work", async () => {
  const s = await setup();
  const chef = await s.addChef("confirmed", new Date());
  const asked = await s.ask("cancel");
  assert.ok(asked.ok);
  const startsAt = new Date(Date.now() - HOUR);
  await db.update(shifts).set({ startsAt }).where(eq(shifts.id, s.shift.id));
  mails.length = 0;
  const decide = (decision: "approved" | "rejected") =>
    decideShiftChangeRequest({ requestId: asked.id, decidedBy: s.clientUser.id, decision });

  assert.deepEqual(await decide("approved"), { ok: false, error: "started" });
  assert.equal((await s.readShift()).status, "filled");
  assert.equal((await db.select().from(placements))[0]!.status, "confirmed");
  assert.equal(mails.length, 0);
  assert.equal((await bellsOf(chef.userId)).length, 0);

  await signIn({ role: "owner" });
  const html = renderToStaticMarkup(await InboxPage({ searchParams: Promise.resolve({}) }));
  assert.match(words(html), /al begonnen of voorbij/);
  assert.match(html, /value="rejected"/);
  assert.doesNotMatch(html, /value="approved"/);

  assert.ok((await decide("rejected")).ok);
  assert.match(mailsTo(s.client.email!)[0]!.subject, /Annulering niet doorgevoerd/);
});

test("the office mail about a request opens the screen where it is decided", async () => {
  const s = await setup();
  assert.ok((await s.ask("change")).ok);
  assert.equal(mails.length, 1);
  assert.match(mails[0]!.html, /href="[^"]*\/admin\/business\/inbox"/);
});

test("the office reads before approving what will happen, and what it has to do itself", async () => {
  const s = await setup();
  await signIn({ role: "owner" });
  const inbox = async (query: Record<string, string> = {}) =>
    words(renderToStaticMarkup(await InboxPage({ searchParams: Promise.resolve(query) })));

  assert.ok((await s.ask("change")).ok);
  const change = await inbox();
  assert.match(change, /Akkoord geven verandert niets aan de dienst/);
  assert.match(change, /annuleer deze dienst en maak een nieuwe/);
  assert.match(change, /Onderwerp: Datum of tijd/);
  assert.doesNotMatch(change, /datetime|Doorgevoerd/);

  await db.delete(clientShiftChangeRequests);
  assert.ok((await s.ask("cancel")).ok);
  assert.match(await inbox(), /De dienst wordt meteen geannuleerd/);

  assert.match(await inbox({ decided: "agreed", shift: s.shift.id }), /Er is nog niets aangepast/);
  assert.match(await inbox({ decided: "gone" }), /al behandeld/);
});
