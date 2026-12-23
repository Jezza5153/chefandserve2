/** A client asks to change or cancel a shift; the office decides. Who hears what, and what really changes. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { eq } from "drizzle-orm";
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import InboxPage from "@/app/(admin)/admin/business/inbox/page";
import { CancelRequestModal } from "@/app/(client)/client/shifts/[shiftId]/CancelRequestModal";
import ClientShiftHubPage from "@/app/(client)/client/shifts/[shiftId]/page";
import { db } from "@/lib/db/client";
import {
  auditLog,
  clientContacts,
  clients,
  clientShiftChangeRequests,
  clientSubmissions,
  notifications,
  placements,
  shifts,
} from "@/lib/db/schema";
import { cancellationCostForShift } from "@/lib/domain/cancellation-cost";
import {
  cancelClientSubmission,
  createShiftChangeRequest,
  decideShiftChangeRequest,
} from "@/lib/domain/shift-change-requests";
import { env } from "@/lib/env";
import { setPref } from "@/lib/integrations/prefs";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser, redirectOf, signIn } from "../_support/factories";
import { login, mails, mailService, revalidated } from "../_support/preload";
import { actor, ask as askAssistant } from "./_tools";

useDatabase();

const flags = env as Record<string, unknown>;
const COSTS_ON = "CLIENT_CANCEL_FEE_ENABLED";
afterEach(() => void delete flags[COSTS_ON]);

const HOUR = 3600_000;
type Kind = "change" | "cancel";

const words = (html: string) =>
  html
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[\s\u00a0]+/g, " ");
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
  const res = await decideShiftChangeRequest({ requestId: asked.id, decidedBy: s.clientUser.id, decision: "approved" });
  assert.ok(res.ok);
  assert.deepEqual(res.news.told, []);
  assert.deepEqual(res.news.notTold.map((p) => [p.kind, p.why]), [["chef", "failed"], ["client", "failed"]]);
  assert.equal((await s.readShift()).status, "cancelled");
  assert.equal((await bellsOf(chef.userId)).length, 1);
});

test("a client who switched these mails off gets the bell, and the office reads why there was no mail", async () => {
  const s = await setup();
  await setPref({ userId: s.clientUser.id, eventKey: "client_shift_change_requested", enabled: false });
  const res = await s.decide("cancel", "rejected");
  assert.ok(res.ok);
  assert.equal(mailsTo(s.client.email!).length, 0);
  assert.equal((await bellsOf(s.clientUser.id)).length, 1);
  assert.deepEqual(res.news.notTold.map((p) => [p.kind, p.why]), [["client", "off"]]);

  await db.update(clients).set({ email: null }).where(eq(clients.id, s.client.id));
  const none = await s.decide("change", "rejected");
  assert.ok(none.ok);
  assert.deepEqual(none.news.notTold.map((p) => [p.kind, p.why]), [["client", "no_address"]]);
});

test("a client with three contacts gets the answer once, at the ones who plan", async () => {
  const s = await setup();
  const contact = (role: "planning" | "emergency" | "finance") => ({
    clientId: s.client.id,
    name: role,
    role,
    email: `${role}@test.invalid`,
  });
  await db.insert(clientContacts).values([contact("planning"), contact("emergency"), contact("finance")]);
  assert.ok((await s.decide("change", "approved")).ok);
  const answers = mails.filter((m) => /Akkoord met uw wijziging/.test(m.subject));
  assert.deepEqual(answers.map((m) => [...m.to].sort()), [["emergency@test.invalid", "planning@test.invalid"]]);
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

/* ----- the office hears of it ----------------------------------------------- */

test("a request rings at the office too, also when no mail gets out", async () => {
  const owner = await signIn({ role: "owner" });
  const s = await setup();
  mailService.refuse = "limit";
  assert.ok((await s.ask("cancel")).ok);
  delete mailService.refuse;
  assert.ok((await s.ask("change")).ok);

  const [cancel, change, ...more] = await bellsOf(owner.id);
  assert.equal(more.length, 0);
  assert.equal(cancel!.title, `${s.client.companyName} wil een dienst annuleren`);
  assert.equal(change!.title, `${s.client.companyName} wil een dienst wijzigen`);
  assert.match(cancel!.body!, /^Sous-chef, /);
  assert.equal(cancel!.actionUrl, "/admin/business/inbox");
});

test("a request that is taken back names the role and the day in words", async () => {
  const owner = await signIn({ role: "owner" });
  const user = await makeUser({ kind: "client" });
  const client = await makeClient({ userId: user.id, companyName: "Hotel Zee" });
  const [submission] = await db
    .insert(clientSubmissions)
    .values({
      externalId: "portal-1",
      rawPayload: {},
      source: "client_portal",
      clientId: client.id,
      companyName: "Hotel Zee",
      contactName: "Eva Test",
      email: "eva@test.invalid",
      roleRequested: "chef_de_partie",
      dateNeeded: "2027-03-01",
    })
    .returning();
  const args = { submissionId: submission!.id, client, requestedBy: user.id, reason: "Toch niet nodig" };
  assert.deepEqual(await cancelClientSubmission(args), { ok: true });

  const text = words(mails[0]!.html);
  const [bell] = await bellsOf(owner.id);
  assert.match(text, /Rol: Chef de partie/);
  assert.match(text, /Datum: 1 maart 2027/);
  assert.equal(bell!.title, "Hotel Zee heeft een aanvraag ingetrokken");
  assert.equal(bell!.body, "Chef de partie, 1 maart 2027");
  assert.equal(bell!.actionUrl, `/admin/business/inbox/client/${submission!.id}`);
});

/* ----- what cancelling costs ------------------------------------------------ */

type Modal = Parameters<typeof CancelRequestModal>[0];

function modalOn(node: ReactNode): Modal | undefined {
  if (Array.isArray(node)) return node.map(modalOn).find(Boolean);
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
  return node.type === CancelRequestModal ? (node.props as unknown as Modal) : modalOn(node.props.children);
}

/** A client with a shift of eight hours and one confirmed chef for 45 euro, `hours` from now. */
async function withCosts(hours: number, v: { confirmed?: boolean; rate?: number | null } = {}) {
  flags[COSTS_ON] = "true";
  const user = await signIn({ user: { kind: "client" } });
  const client = await makeClient({ userId: user.id });
  const { confirmed = true, rate = 4500 } = v;
  const shift = await makeShift({ clientId: client.id, startsAt: new Date(Date.now() + hours * HOUR), clientRateCents: rate });
  if (confirmed) await makePlacement({ shiftId: shift.id, chefId: (await makeChef()).id, status: "confirmed" });
  const open = async () =>
    modalOn(await ClientShiftHubPage({ params: Promise.resolve({ shiftId: shift.id }), searchParams: Promise.resolve({}) }))!;
  /** Send the form the way it is on the screen. */
  const send = async (form: Modal, reason = "Het evenement gaat niet door") => {
    const html = renderToStaticMarkup(<CancelRequestModal {...form} />);
    const data = new FormData();
    for (const [, name, value] of html.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)"/g)) data.set(name!, value!);
    data.set("reason", reason);
    return form.cost!.send(null, data);
  };
  const stored = () => db.select().from(clientShiftChangeRequests);
  return { client, shift, open, send, stored };
}
const plain = (text: string | null | undefined) => (text ?? "").replace(/\u00a0/g, " ");

test("the amount on the screen is what is stored, mailed and told by the assistant", async () => {
  const s = await withCosts(30);
  const form = await s.open();
  assert.match(plain(form.cost!.text), /€ 180,00, exclusief btw\. Dat is 50% van 8 uur x € 45,00/);
  assert.match(words(renderToStaticMarkup(<CancelRequestModal {...form} />)), /48 uur.*Algemene voorwaarden.*Kantoor bevestigt de annulering en de kosten/);

  assert.equal(await redirectOf(s.send(form)), `/client/shifts/${s.shift.id}?ok=cancel`);
  const [request, ...more] = await s.stored();
  assert.equal(more.length, 0);
  assert.deepEqual([request!.shownCostPercent, request!.shownCostCents], [50, 18000]);
  assert.match(words(mails[0]!.html), /Kosten getoond aan de klant: 50%, € 180,00 excl\. btw/);
  const [record] = await db.select().from(auditLog).where(eq(auditLog.action, "client_shift_change.cancel_requested"));
  assert.equal((record!.after as { shownCostCents: number }).shownCostCents, 18000);

  const { data } = await askAssistant<{ requests: { kostenGetoondAanKlant: string }[] }>("clients.shift_requests", {}, await actor());
  assert.match(plain(JSON.stringify(data)), /"kostenGetoondAanKlant":"50%, € 180,00 excl\. btw"/);
});

test("the costs went up while the form was open: nothing is sent, and the client reads what it costs now", async (t) => {
  const s = await withCosts(24.5);
  const form = await s.open();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + HOUR });

  const answer = plain(await s.send(form));
  assert.match(answer, /nog niet verstuurd.*€ 360,00, exclusief btw\. Dat is 100%/);
  // Without this the form keeps the old costs, and sending again is refused again.
  assert.deepEqual(revalidated, [`/client/shifts/${s.shift.id}`]);
  assert.equal((await s.stored()).length, 0);
  assert.equal(mails.length, 0);

  const fresh = await s.open();
  assert.equal(await redirectOf(s.send(fresh)), `/client/shifts/${s.shift.id}?ok=cancel`);
  assert.equal((await s.stored())[0]!.shownCostCents, 36000);
});

test("an amount that somebody changed in the form is not taken over", async () => {
  const s = await withCosts(30);
  const { cost, ...form } = await s.open();
  assert.match(plain(await s.send({ ...form, cost: { ...cost!, percent: 0, cents: 0 } })), /€ 180,00/);
  assert.equal((await s.stored()).length, 0);
});

test("sent twice, there is one request; without a reason there is none", async () => {
  const s = await withCosts(30);
  const form = await s.open();
  assert.match((await s.send(form, "nee"))!, /minstens 5 tekens/);
  assert.equal((await s.stored()).length, 0);
  const url = `/client/shifts/${s.shift.id}`;
  assert.equal(await redirectOf(s.send(form)), `${url}?ok=cancel`);
  assert.equal(await redirectOf(s.send(form)), `${url}?err=duplicate`);
  assert.equal((await s.stored()).length, 1);
});

test("free is stored as free; not known is not stored as free", async () => {
  const free = await withCosts(60);
  await redirectOf(free.send(await free.open()));
  assert.match(words(mails.at(-1)!.html), /getoond aan de klant: kosteloos/);
  const noChef = await withCosts(30, { confirmed: false });
  await redirectOf(noChef.send(await noChef.open()));
  assert.doesNotMatch(words(mails.at(-1)!.html), /getoond aan de klant/);
  const noRate = await withCosts(30, { rate: 0 });
  await redirectOf(noRate.send(await noRate.open()));
  assert.match(words(mails.at(-1)!.html), /getoond aan de klant: 50%, zonder bedrag/);

  const rows = await free.stored();
  const of = (shiftId: string) => rows.filter((row) => row.shiftId === shiftId).map((row) => [row.shownCostPercent, row.shownCostCents]);
  assert.deepEqual(of(free.shift.id), [[0, 0]]);
  assert.deepEqual(of(noChef.shift.id), [[null, null]]);
  assert.deepEqual(of(noRate.shift.id), [[50, null]]);
});

test("exactly 48 hours before the start is half, exactly 24 hours too, also when the clock changes", async (t) => {
  const s = await withCosts(30);
  // Sunday 10:00, in the night after the clock went forward: 48 hours before is Friday 09:00.
  const startsAt = new Date("2027-03-28T08:00:00Z");
  await db.update(shifts).set({ startsAt, endsAt: new Date("2027-03-28T16:00:00Z") });
  const reads = async (moment: string) => {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(moment) });
    return plain((await s.open()).cost!.text);
  };
  assert.equal(await reads("2027-03-26T07:59:59Z"), "Nu annuleren is kosteloos. Dat kan tot vrijdag 26 maart om 09:00.");
  assert.match(await reads("2027-03-26T08:00:00Z"), /€ 180,00.* 50% .*Vanaf zaterdag 27 maart om 09:00 is het 100%/);
  assert.match(await reads("2027-03-27T08:00:00Z"), /€ 180,00.* 50% /);
  assert.match(await reads("2027-03-27T08:00:01Z"), /€ 360,00.* 100% /);
  assert.equal(await redirectOf(s.send(await s.open())), `/client/shifts/${s.shift.id}?ok=cancel`);
  assert.deepEqual((await s.stored()).map((row) => [row.shownCostPercent, row.shownCostCents]), [[100, 36000]]);
});

test("only a chef who is confirmed now costs something, by the rate that was agreed", async () => {
  const s = await withCosts(30);
  const cost = async (clientId = s.client.id) => (await cancellationCostForShift(s.shift.id, clientId, new Date()))?.cents;
  for (const status of ["draft", "proposed", "accepted", "rejected", "cancelled", "no_show"] as const) {
    // Left from an earlier booking.
    await makePlacement({ shiftId: s.shift.id, chefId: (await makeChef()).id, status, agreedClientRateCents: 9900 });
  }
  assert.equal(await cost(), 18000);
  await makePlacement({ shiftId: s.shift.id, chefId: (await makeChef()).id, agreedClientRateCents: 5000 });
  assert.equal(await cost(), 38000);
  assert.equal(await cost((await makeClient()).id), undefined);
});

test("while the costs are shown nobody cancels without having read them, and a change goes as before", async () => {
  const s = await withCosts(30);
  const url = `/client/shifts/${s.shift.id}`;
  const { action } = await s.open();
  const send = (kind: Kind) => {
    const data = new FormData();
    data.set("kind", kind);
    data.set("reason", "Het evenement is verschoven");
    return redirectOf(Promise.resolve(action(data)));
  };
  assert.equal(await send("cancel"), `${url}?err=cost_changed`);
  assert.equal((await s.stored()).length, 0);
  assert.equal(await send("change"), `${url}?ok=change`);
  assert.deepEqual((await s.stored()).map((row) => [row.kind, row.shownCostCents]), [["change", null]]);
});

test("a form that is still open after logging out sends nothing", async () => {
  const s = await withCosts(30);
  const form = await s.open();
  login.session = null;
  assert.match(await redirectOf(s.send(form)), /^\/login/);
  const data = new FormData();
  data.set("reason", "Het evenement gaat niet door");
  assert.match(await redirectOf(Promise.resolve(form.action(data))), /^\/login/);
  assert.equal((await s.stored()).length, 0);
  assert.equal(mails.length, 0);
});

test("a client gets no costs of a shift that belongs to another client", async () => {
  flags[COSTS_ON] = "true";
  const s = await setup();
  await s.addChef("confirmed", new Date());
  const other = await makeClient();
  const result = await createShiftChangeRequest({
    shiftId: s.shift.id,
    clientId: other.id,
    requestedBy: s.clientUser.id,
    kind: "cancel",
    reason: "Het evenement gaat niet door",
  });
  assert.deepEqual(result, { ok: false, error: "not_found" });
});

test("with the switch off nobody reads about costs, and a request is sent as before", async () => {
  const s = await withCosts(30);
  delete flags[COSTS_ON];
  const form = await s.open();
  assert.ok(!form.cost);
  const data = new FormData();
  data.set("kind", "cancel");
  data.set("reason", "Het evenement gaat niet door");
  assert.equal(await redirectOf(Promise.resolve(form.action(data))), `/client/shifts/${s.shift.id}?ok=cancel`);
  const [request] = await s.stored();
  assert.deepEqual([request!.shownCostPercent, request!.shownCostCents], [null, null]);
  assert.doesNotMatch(words(mails[0]!.html), /Kosten|€/);
});
