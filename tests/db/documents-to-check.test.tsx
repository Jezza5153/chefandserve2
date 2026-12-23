/** The papers that wait for the office, the ones that run out, and what a chef hears about a refusal. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { eq } from "drizzle-orm";

import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import DocumentsPage from "@/app/(admin)/admin/business/chefs/documenten/page";
import DashboardPage from "@/app/(admin)/admin/business/page";
import { db } from "@/lib/db/client";
import { agendaEvents, chefDocuments, emailMessages, notifications, payrollBatches } from "@/lib/db/schema";
import { reviewChefDocument } from "@/lib/domain/chef-documents";
import { addDaysToKey, amsterdamDayKey, parseDutchDateTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift, makeUser, redirectOf, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";
import { actor, ask } from "./_tools";

useDatabase();
const flags = env as Record<string, unknown>;
afterEach(() => {
  flags.DOCUMENT_CHEF_MESSAGES_ENABLED = undefined;
  mailService.refuse = undefined;
});

const DAY = 86_400_000;
const day = (n: number) => addDaysToKey(amsterdamDayKey(new Date()), n);
const lastDay = (n: number) => parseDutchDateTime(day(n), "12:00")!;
const LIST = "/admin/business/chefs/documenten";

type Doc = Partial<typeof chefDocuments.$inferInsert> & { chefId: string };
/** A paper that came in `waiting` days ago. */
async function paper({ waiting = 0, ...v }: Doc & { waiting?: number }) {
  const [row] = await db
    .insert(chefDocuments)
    .values({
      type: "certificate", filename: "paspoort-123456782.pdf", r2Key: crypto.randomUUID(),
      createdAt: new Date(Date.now() - waiting * DAY), ...v,
    })
    .returning();
  return row!;
}

const listHtml = async () => show(await DocumentsPage(), LIST);
/** The lines under one heading of the list, and the number in it. */
function part(html: string, heading: string) {
  const [section] = html.split("<section").filter((s) => words(s).includes(`${heading} (`));
  assert.ok(section, heading);
  const count = Number(words(section).match(/\((\d+)\)/)![1]);
  return { count, lines: [...section.matchAll(/<li.*?<\/li>/gs)].map((m) => words(m[0]).trim()) };
}
const vandaag = async (query: Record<string, string> = {}) => show(await DashboardPage({ searchParams: Promise.resolve(query) }), "/admin/business");
/** The number and the link of the card on the first page. No card: null. */
async function card() {
  const cards = (await vandaag()).split(/(?=<(?:a|div)[^>]*flex min-h-\[44px\])/);
  const own = cards.find((html) => words(html).trim().startsWith("Documenten te controleren"));
  if (!own) return null;
  const text = words(own);
  return { number: Number(text.match(/te controleren (\d+)/)![1]), linked: own.startsWith("<a ") && own.includes(`href="${LIST}"`), text };
}

test("one list, with who works soon on top and then what waits longest; the first page and the assistant count the same", async () => {
  const ctx = await actor();
  const [first, second, soon] = [await makeChef(), await makeChef(), await makeChef()];
  await paper({ chefId: second.id, waiting: 3, type: "bsn_registration" });
  await paper({ chefId: first.id, waiting: 9 });
  await paper({ chefId: soon.id, waiting: 1, type: "id_copy_front" });
  await paper({ chefId: first.id, waiting: 0, type: "other", status: "needs_review" });
  const client = await makeClient();
  const shift = await makeShift({ clientId: client.id, startsAt: new Date(Date.now() + 5 * DAY) });
  await makePlacement({ shiftId: shift.id, chefId: soon.id, status: "accepted" });
  const late = await makeShift({ clientId: client.id, startsAt: new Date(Date.now() + 40 * DAY) });
  await makePlacement({ shiftId: late.id, chefId: second.id, status: "confirmed" });

  const html = await listHtml();
  const { count, lines } = part(html, "Te controleren");
  assert.equal(count, 4);
  assert.deepEqual(lines.map((line) => line.replace(/ Werkt op .* · /, " (werkt) ")), [
    `${soon.fullName} · Kopie ID voorkant (werkt) wacht 1 dag`,
    `${first.fullName} · Certificaat wacht 9 dagen`,
    `${second.fullName} · Uittreksel gemeente wacht 3 dagen`,
    `${first.fullName} · Overig vandaag binnengekomen`,
  ]);
  assert.ok(html.includes(`href="/admin/business/chefs/${soon.id}#documenten"`));
  assert.doesNotMatch(html, /\.pdf|123456782/, "never the name of the file");

  const onVandaag = await card();
  assert.deepEqual([onVandaag!.number, onVandaag!.linked], [4, true]);
  assert.match(onVandaag!.text, /wacht al 9 dagen .*1 chef werkt binnen 14 dagen/);

  type ToReview = { count: number; documents: { chefId: string; chef: string; soort: string; wacht: string; eerste_dienst: string | null }[] };
  const { data, summary } = await ask<ToReview>("documents.to_review", { limit: 2 }, ctx);
  assert.deepEqual([data.count, data.documents.map((d) => [d.chefId, d.wacht])], [4, [[soon.id, "1 dag"], [first.id, "9 dagen"]]]);
  assert.ok(data.documents[0]!.eerste_dienst);
  assert.match(summary, /^4 document\(en\) te controleren, waarvan 1 van een chef die binnen twee weken werkt/);
  await paper({ chefId: soon.id });
  assert.match((await ask("documents.to_review", { limit: 1 }, ctx)).summary, /^5 .*waarvan 2 van een chef/, "all of them, not only the shown ones");
  assert.doesNotMatch(JSON.stringify(data), /\.pdf|123456782/);
});

test("what needs no look, or had one, does not wait", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef();
  await paper({ chefId: chef.id, type: "cv" });
  await paper({ chefId: chef.id, type: "photo" });
  await paper({ chefId: chef.id, status: "verified" });
  await paper({ chefId: chef.id, status: "rejected" });
  await paper({ chefId: chef.id, deletedAt: new Date() });
  await paper({ chefId: chef.id, expiresAt: lastDay(-1) });
  await paper({ chefId: (await makeChef({ deletedAt: new Date() })).id });
  await paper({ chefId: (await makeChef({ status: "archived" })).id });
  assert.deepEqual(part(await listHtml(), "Te controleren"), { count: 0, lines: [] });
  assert.equal(await card(), null, "no card with a zero");
});

test("the list says what runs out within thirty days and what is over, also when only the date is known", async () => {
  await signIn({ role: "owner" });
  const names = { soon: await makeChef(), over: await makeChef(), date: await makeChef({ idExpiresAt: day(-4) }), gone: await makeChef({ status: "archived" }) };
  await paper({ chefId: names.soon.id, status: "verified", expiresAt: lastDay(0) });
  await paper({ chefId: names.soon.id, status: "verified", type: "other", expiresAt: lastDay(30) });
  await paper({ chefId: names.soon.id, status: "verified", expiresAt: lastDay(31) });
  await paper({ chefId: names.over.id, status: "expired", expiresAt: lastDay(-9) });
  await paper({ chefId: names.gone.id, status: "expired", expiresAt: lastDay(-9) });
  // A newer ID was checked: the old one says nothing any more.
  const renewed = await makeChef({ idExpiresAt: day(900) });
  await paper({ chefId: renewed.id, type: "id_document", status: "verified", expiresAt: lastDay(10) });

  const html = await listHtml();
  const soon = part(html, "Verloopt binnen 30 dagen");
  assert.equal(soon.count, 2);
  assert.match(soon.lines[0]!, new RegExp(`^${names.soon.fullName} · Certificaat geldig tot en met .*, dat is vandaag$`));
  assert.match(soon.lines[1]!, /Overig geldig tot en met .*, nog 30 dagen$/);
  const over = part(html, "Verlopen");
  assert.equal(over.count, 2);
  assert.match(over.lines[0]!, new RegExp(`^${names.date.fullName} · ID-bewijs verlopen, .*alleen de datum is ingevuld, er is geen kopie$`));
  assert.match(over.lines[1]!, new RegExp(`^${names.over.fullName} · Certificaat verlopen, geldig tot en met`));

  const first = words(await vandaag());
  assert.match(first, /2 documenten verlopen binnen 30 dagen/);
  assert.ok(!first.includes(renewed.fullName) || !first.includes(`eerste: ${renewed.fullName}`));
});

test("Vandaag counts all papers that run out, not only the first five", async () => {
  await signIn({ role: "owner" });
  for (let i = 1; i <= 7; i++) await paper({ chefId: (await makeChef()).id, status: "verified", expiresAt: lastDay(i) });
  const html = await vandaag();
  assert.match(words(html), /7 documenten verlopen binnen 30 dagen/);
  assert.ok(html.includes(`href="${LIST}"`));
});

test("a replaced ID is no risk for a coming shift, one that runs out is", async () => {
  const ctx = await actor();
  const client = await makeClient();
  const works = async (idExpiresAt: string) => {
    const chef = await makeChef({ idExpiresAt });
    await paper({ chefId: chef.id, type: "id_document", status: "verified", expiresAt: lastDay(3) });
    const shift = await makeShift({ clientId: client.id, startsAt: new Date(Date.now() + 2 * DAY) });
    await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "confirmed" });
    return chef;
  };
  const [renewed, runsOut] = [await works(day(900)), await works(day(3))];
  const risks = JSON.stringify((await ask("risks.scan", {}, ctx)).data);
  assert.ok(risks.includes(runsOut.fullName), risks);
  assert.ok(!risks.includes(renewed.fullName), risks);
});

test("only who may change chefs opens the list; somebody else on Vandaag sees the number without a link", async () => {
  await signIn({ role: "boekhouding", grants: ["cockpit.read", "chefs.read"] });
  await paper({ chefId: (await makeChef()).id });
  assert.doesNotMatch(await redirectOf(DocumentsPage()), /documenten/);
  const seen = await card();
  assert.deepEqual([seen!.number, seen!.linked], [1, false]);
});

/* ----- a refusal ----------------------------------------------------------------- */

/** Refuse a paper on the chef page: where it goes, and what the page then says. */
async function refuse(chefId: string, documentId: string, explanation = "") {
  const page = async (query: Record<string, string> = {}) =>
    ChefPage({ params: Promise.resolve({ id: chefId }), searchParams: Promise.resolve(query) });
  const action = actionOf(await page(), { prop: "refuseDocument" }) as unknown as (was: null, form: FormData) => Promise<string>;
  const form = new FormData();
  for (const [name, value] of Object.entries({ documentId, why: "unreadable", explanation })) form.set(name, value);
  const to = await redirectOf(action(null, form));
  return words(await show(await page(Object.fromEntries(new URL(to, "https://x.test").searchParams)), `/admin/business/chefs/${chefId}`));
}
const chefWithLogin = async (status: "active" | "disabled" = "active", v: Parameters<typeof makeChef>[0] = {}) => {
  const user = await makeUser({ kind: "chef", status });
  return makeChef({ userId: user.id, email: `chef-${user.id}@test.invalid`, ...v });
};
const NOT_TOLD = /De chef krijgt hier geen bericht van\. Bel of mail zelf\./;
const status = async (id: string) => (await db.select().from(chefDocuments).where(eq(chefDocuments.id, id)))[0]!.status;

test("with the messages off the chef hears nothing, and the office reads that it has to call", async () => {
  await signIn({ role: "owner" });
  const chef = await chefWithLogin();
  const doc = await paper({ chefId: chef.id });
  assert.match(await refuse(chef.id, doc.id), NOT_TOLD);
  assert.deepEqual([await status(doc.id), mails.length, (await db.select().from(notifications)).length], ["rejected", 0, 0]);
});

test("with the messages on the chef reads the kind of paper and why, in the app and in a mail, and no more", async () => {
  flags.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  await signIn({ role: "owner" });
  const chef = await chefWithLogin();
  const doc = await paper({ chefId: chef.id, type: "id_copy_back" });
  const text = await refuse(chef.id, doc.id, "De onderkant valt eraf");
  assert.match(text, /De chef heeft een mail gekregen met de reden\./);
  assert.doesNotMatch(text, NOT_TOLD);

  const [bell, ...more] = await db.select().from(notifications);
  assert.equal(more.length, 0);
  assert.deepEqual([bell!.userId, bell!.title, bell!.actionUrl], [chef.userId, "Niet goedgekeurd: Kopie ID achterkant", "/chef/documenten"]);
  assert.match(bell!.body!, /^Niet goed leesbaar\. De onderkant valt eraf/);
  assert.deepEqual(mails.map((mail) => mail.to), [[chef.email]]);
  assert.match(mails[0]!.html, /Kopie ID achterkant/);
  assert.match(mails[0]!.html, /De onderkant valt eraf/);
  assert.match(mails[0]!.html, /\/chef\/documenten/);
  assert.doesNotMatch(JSON.stringify([bell, mails]), /\.pdf|123456782/);
  assert.deepEqual((await db.select().from(emailMessages)).map((m) => [m.toEmail, m.eventKey]), [[chef.email, "document_refused"]]);
});

test("two clicks on a refusal send one message, and a paper the chef took away in the meantime sends none", async () => {
  flags.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  const owner = await signIn({ role: "owner" });
  const chef = await chefWithLogin();
  const verdict = { ok: false, why: "unreadable", explanation: "" } as const;
  const judge = (documentId: string) => reviewChefDocument({ chefId: chef.id, documentId, actorUserId: owner.id, verdict });
  const [doc, taken] = [await paper({ chefId: chef.id }), await paper({ chefId: chef.id, deletedAt: new Date() })];
  const both = await Promise.all([judge(doc.id), judge(doc.id)]);
  assert.equal(both.filter((answer) => answer.ok).length, 1);
  assert.ok(!(await judge(taken.id)).ok);
  assert.deepEqual([mails.length, (await db.select().from(notifications)).length], [1, 1]);
});

test("a chef who cannot log in gets no message, and the office reads that it has to call", async () => {
  flags.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  await signIn({ role: "owner" });
  for (const chef of [await makeChef(), await chefWithLogin("disabled")]) {
    const doc = await paper({ chefId: chef.id });
    assert.match(await refuse(chef.id, doc.id), NOT_TOLD);
  }
  assert.deepEqual([mails.length, (await db.select().from(notifications)).length], [0, 0]);
});

test("a mail that does not go out leaves the refusal as it is, and does not say that the chef was told", async () => {
  flags.DOCUMENT_CHEF_MESSAGES_ENABLED = "true";
  mailService.refuse = "down";
  await signIn({ role: "owner" });
  const chef = await chefWithLogin();
  const doc = await paper({ chefId: chef.id });
  assert.match(await refuse(chef.id, doc.id), NOT_TOLD);
  assert.equal(await status(doc.id), "rejected");
  assert.deepEqual((await db.select().from(emailMessages)).map((m) => m.status), ["failed"]);
});

/* ----- the answers of Vandaag ------------------------------------------------------- */

test("a promise that is too short is not saved and says so; a real one says that it is on the agenda", async () => {
  await signIn({ role: "owner" });
  const write = async (title: string) => {
    const form = new FormData();
    form.set("title", title);
    const page = await DashboardPage({ searchParams: Promise.resolve({}) });
    const to = await redirectOf(actionOf(page, { button: "Vastleggen" })(form));
    return words(await vandaag(Object.fromEntries(new URL(to, "https://x.test").searchParams)));
  };
  assert.match(await write(" ab "), /Niet vastgelegd — schrijf in een paar woorden wat je hebt beloofd\./);
  assert.equal((await db.select().from(agendaEvents)).length, 0);
  assert.match(await write("Vrijdag bellen"), /Belofte vastgelegd — staat op de agenda\./);
  assert.equal((await db.select().from(agendaEvents)).length, 1);
});

test("a word in the address that means nothing is no message that something was done", async () => {
  await signIn({ role: "owner" });
  const plain = words(await vandaag());
  assert.equal(words(await vandaag({ done: "iets-anders" })), plain);
  assert.equal(words(await vandaag({ done: "constructor" })), plain);
});

test("a proposal or a confirmation that is stopped names every reason, and does not promise that a reason always helps", async () => {
  await signIn({ role: "owner" });
  const text = words(await vandaag({ done: "geblokkeerd" }));
  assert.match(text, /Niet doorgevoerd\. [^.]*niet beschikbaar op die dag[^.]*de regels voor werktijd en rust[^.]*\./);
  assert.match(text, /Bij een harde grens voor werktijd helpt een reden niet\./);
  assert.doesNotMatch(text, /Niet voorgesteld/);
});

test("the assistant names the state of a payroll batch in Dutch", async () => {
  const ctx = await actor();
  const period = { periodStart: new Date("2026-10-01"), periodEnd: new Date("2026-10-31") };
  await db.insert(payrollBatches).values((["partially_failed", "void"] as const).map((state) => ({ ...period, status: state })));
  const { data } = await ask("payroll.read", {}, ctx);
  assert.match(JSON.stringify(data), /deels mislukt/);
  assert.match(JSON.stringify(data), /geannuleerd/);
  assert.doesNotMatch(JSON.stringify(data), /partially_failed|"void"/);
});
