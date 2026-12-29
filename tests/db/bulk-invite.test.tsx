/** Inviting several chefs in one go: first who gets a mail, then the mails, and what became of each. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { eq, sql } from "drizzle-orm";

import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import ChefsPage from "@/app/(admin)/admin/business/chefs/page";
import InvitePage from "@/app/(admin)/admin/business/chefs/uitnodigen/page";
import { db } from "@/lib/db/client";
import { auditLog, chefs, users } from "@/lib/db/schema";
import { chosenChefs, inviteChefs, INVITES_AT_ONCE, MAX_CHOSEN, previewInvites } from "@/lib/domain/bulk-invite";
import { env } from "@/lib/env";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, mails, mailService, onFetch, revalidated } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();
const flags = env as Record<string, unknown>;
beforeEach(() => void (flags.BULK_INVITE_ENABLED = "true"));
afterEach(() => {
  delete flags.BULK_INVITE_ENABLED;
  delete mailService.refuse;
  cookieJar.clear();
});

const RIGHTS = new Set(ROLE_GRANTS.planner);
const mailed = () => mails.flatMap((mail) => mail.to).sort();
const invitePage = (query: Record<string, string | string[]>) => InvitePage({ searchParams: Promise.resolve(query) });
const listPage = async (query: Record<string, string> = {}) => show(await ChefsPage({ searchParams: Promise.resolve(query) }), "/admin/business/chefs");
type Send = (previous: string | null, form: FormData) => Promise<string>;

/** The page with these chefs, and the button on it as it stands now. */
async function opened(ids: string[]) {
  const page = await invitePage({ chef: ids });
  const html = await show(page, "/admin");
  const form = new FormData();
  for (const [, name, value] of html.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)"/g)) form.append(name!, value!);
  return { html, send: () => (actionOf(page, { prop: "action" }) as unknown as Send)(null, form) };
}
/** Presses the button and reads the page after it. */
async function sent(ids: string[]) {
  const to = new URL(await redirectOf((await opened(ids)).send()), "https://x.test");
  const query = { chef: to.searchParams.getAll("chef"), gedaan: to.searchParams.get("gedaan")! };
  return words(await show(await invitePage(query), "/admin"));
}

test("first who gets a mail, who does not and why, and nothing goes out", async () => {
  await signIn({ role: "planner" });
  const ready = await makeChef({ fullName: "Anna Klaar", email: " Anna@Test.invalid " });
  const waiting = await makeChef({
    fullName: "Bas Wacht", email: "nieuw@test.invalid",
    userId: (await makeUser({ kind: "chef", status: "invited", email: "bas@test.invalid" })).id,
  });
  const not = [
    [await makeChef({ fullName: "Cor Actief", userId: (await makeUser({ kind: "chef", status: "active" })).id }), "kan al inloggen"],
    [await makeChef({ fullName: "Dirk Uit", userId: (await makeUser({ kind: "chef", status: "disabled" })).id }), "de toegang is ingetrokken"],
    [await makeChef({ fullName: "Eva Zonder", email: null }), "er staat geen e-mailadres op het profiel"],
    [await makeChef({ fullName: "Frans Fout", email: "frans@" }), "het e-mailadres op het profiel klopt niet"],
    [await makeChef({ fullName: "Gerda Weg", status: "archived" }), "staat op gearchiveerd"],
  ] as const;
  await makeUser({ name: "Vaste Collega", email: "kantoor@test.invalid" });
  const colleague = await makeChef({ fullName: "Hans Kantoor", email: "kantoor@test.invalid" });
  const twins = [await makeChef({ fullName: "Ivo Samen", email: "samen@test.invalid" }), await makeChef({ fullName: "Jan Samen", email: "Samen@test.invalid" })];
  const gone = await makeChef({ fullName: "Kees Verwijderd", deletedAt: new Date() });

  const all = [ready, waiting, ...not.map(([chef]) => chef), colleague, ...twins, gone].map((chef) => chef.id);
  const text = words((await opened(all)).html);
  const [yes, no] = text.split("Krijgt geen mail");
  // A login that waits has its own address: that is where the mail goes.
  assert.match(yes!, /Krijgt een mail \(2\) Anna Klaar · anna@test\.invalid Bas Wacht · bas@test\.invalid \(inlogadres; op het profiel staat nieuw@test\.invalid\) Uitnodigen en 2 mails versturen/);
  for (const [chef, why] of not) assert.ok(no!.includes(`${chef.fullName} : ${why}`), `${chef.fullName}: ${no}`);
  assert.match(no!, /Hans Kantoor : dit e-mailadres hoort al bij de login van Vaste Collega \(medewerker\)/);
  assert.match(no!, /Ivo Samen : heeft hetzelfde e-mailadres als Jan Samen/);
  assert.match(no!, /Verwijderde chef : bestaat niet meer/);
  assert.doesNotMatch(text, /Kees/);
  assert.equal(mails.length, 0);
  assert.equal((await db.select().from(auditLog)).length, 0);
});

test("one press: everybody a login and one mail, and the page says so for each", async () => {
  await signIn({ role: "planner" });
  const [a, b] = [await makeChef({ fullName: "Anna Klaar" }), await makeChef({ fullName: "Bas Klaar" })];
  const after = await sent([a.id, b.id]);
  assert.deepEqual(mailed(), [a.email, b.email].sort());
  assert.match(after, /Wat er net is gebeurd Anna Klaar : de welkomstmail is verstuurd\. Bas Klaar : de welkomstmail is verstuurd\./);
  assert.match(after, /Van deze 2 chefs krijgt nu niemand een mail/);
  for (const { id } of [a, b]) {
    const [login] = await db.select({ status: users.status }).from(chefs).innerJoin(users, eq(users.id, chefs.userId)).where(eq(chefs.id, id));
    assert.equal(login!.status, "active");
  }
  const [line] = await db.select().from(auditLog).where(eq(auditLog.action, "chefs.bulk_invited"));
  assert.deepEqual(line!.after, { results: [{ id: a.id, outcome: "mailed" }, { id: b.id, outcome: "mailed" }] });
});

test("two presses at once, or the same press later, are one mail each", async () => {
  const actor = await signIn({ role: "planner" });
  const ids = [(await makeChef()).id, (await makeChef()).id];
  const { group } = await previewInvites(ids, RIGHTS);
  const press = () => inviteChefs({ ids, group, actorUserId: actor.id, rights: RIGHTS });
  const both = await Promise.all([press(), press()]);
  assert.ok(both.some((r) => r.ok));
  assert.equal(mails.length, 2);
  const later = await press();
  assert.equal(later.ok || later.error, "Er is niets verstuurd: niemand van deze chefs heeft nu nog een uitnodiging nodig.");
  assert.equal(mails.length, 2);
});

test("another chef on the list than on the screen: nothing goes out, also when the address is the same", async () => {
  await signIn({ role: "planner" });
  const [a, b] = [await makeChef({ email: "samen@test.invalid" }), await makeChef({ email: null })];
  const { send } = await opened([a.id, b.id]);
  await db.update(chefs).set({ email: null }).where(eq(chefs.id, a.id));
  await db.update(chefs).set({ email: "samen@test.invalid" }).where(eq(chefs.id, b.id));
  assert.match(await send(), /de lijst is veranderd sinds je hem bekeek/);
  assert.equal(mails.length, 0);
});

test("another address on the list than on the screen: nothing goes out", async () => {
  await signIn({ role: "planner" });
  const [a, b] = [await makeChef(), await makeChef()];
  const { send } = await opened([a.id, b.id]);
  await db.update(chefs).set({ email: "ander@test.invalid" }).where(eq(chefs.id, b.id));
  assert.match(await send(), /de lijst is veranderd sinds je hem bekeek/);
  assert.deepEqual(revalidated, ["/admin/business/chefs/uitnodigen"], "now the page shows the new list");
  assert.equal(mails.length, 0);
  await sent([a.id, b.id]);
  assert.deepEqual(mailed(), [a.email, "ander@test.invalid"].sort());
});

test("a mail that did not leave is told, and can be sent once more", async () => {
  await signIn({ role: "planner" });
  const chef = await makeChef({ fullName: "Anna Klaar" });
  mailService.refuse = "daily limit";
  assert.match(await sent([chef.id]), /Anna Klaar : kan inloggen, maar de welkomstmail is niet verstuurd/);
  assert.match(words(await listPage()), /Welkomstmail niet verstuurd/);
  assert.match(words(await listPage({ login: "none" })), /Anna Klaar/);
  assert.match(words((await opened([chef.id])).html), /kan al inloggen, maar de eerste mail is niet verstuurd/);

  delete mailService.refuse;
  assert.match(await sent([chef.id]), /Anna Klaar : de welkomstmail is verstuurd/);
  assert.equal(mails.length, 1);
  assert.match(words((await opened([chef.id])).html), /Anna Klaar : kan al inloggen/);
  assert.doesNotMatch(words(await listPage()), /Welkomstmail niet verstuurd/);
  assert.doesNotMatch(words(await listPage({ login: "none" })), /Anna Klaar/);
});

test("a second try is the same mail for the mail service, so a late first one does not arrive twice", async (t) => {
  await signIn({ role: "planner" });
  const chef = await makeChef();
  const keys: (string | null)[] = [];
  t.after(
    onFetch((url, init) => {
      if (!url.startsWith("https://api.resend.com/")) return undefined;
      keys.push(new Headers(init?.headers).get("Idempotency-Key"));
      return keys.length === 1 ? Promise.reject(new Error("too slow")) : undefined;
    }),
  );
  await sent([chef.id]);
  await sent([chef.id]);
  assert.equal(keys.length, 2);
  assert.ok(keys[0]);
  assert.equal(keys[1], keys[0]);
});

test("one who fails does not stop the others, and each has an own answer", async (t) => {
  await signIn({ role: "planner" });
  const [a, b, c, d] = [
    await makeChef({ fullName: "Anna Een" }), await makeChef({ fullName: "Bas Twee" }),
    await makeChef({ fullName: "Cor Drie" }), await makeChef({ fullName: "Dirk Vier" }),
  ];
  t.after(
    onFetch((url, init) => {
      if (!url.startsWith("https://api.resend.com/")) return undefined;
      // While the first mail leaves, a colleague removes the second chef.
      if (String(init?.body).includes(a.email!)) {
        return db.update(chefs).set({ deletedAt: new Date() }).where(eq(chefs.id, b.id)).then(() => Response.json({ id: "first" }));
      }
      const wrong = String(init?.body).includes(c.email!);
      return wrong ? Promise.resolve(Response.json({ name: "validation_error", message: "bad address" }, { status: 422 })) : undefined;
    }),
  );
  await sent([a.id, b.id, c.id, d.id]);
  assert.deepEqual(mailed(), [d.email]);
  const [line] = await db.select().from(auditLog).where(eq(auditLog.action, "chefs.bulk_invited"));
  const outcomes = [[a, "mailed"], [b, "refused"], [c, "no_mail"], [d, "mailed"]] as const;
  assert.deepEqual(line!.after, { results: outcomes.map(([{ id }, outcome]) => ({ id, outcome })) });
});

test("what a colleague changes while the first mails leave still counts for the next ones", async (t) => {
  await signIn({ role: "planner" });
  const login = async (status: "invited" | "active") => (await makeUser({ kind: "chef", status })).id;
  const first = await makeChef({ fullName: "Anna Een" });
  const withdrawn = await makeChef({ fullName: "Bas Twee", userId: await login("invited") });
  const archived = await makeChef({ fullName: "Cor Drie" });
  const moved = await makeChef({ fullName: "Dirk Vier" });
  const mailedByColleague = await makeChef({ fullName: "Eva Vijf", userId: await login("invited") });
  const last = await makeChef({ fullName: "Frans Zes" });
  t.after(
    onFetch((url, init) => {
      if (!url.startsWith("https://api.resend.com/") || !String(init?.body).includes(first.email!)) return undefined;
      const during = async () => {
        await db.update(users).set({ status: "disabled" }).where(eq(users.id, withdrawn.userId!));
        await db.update(chefs).set({ status: "archived" }).where(eq(chefs.id, archived.id));
        await db.update(chefs).set({ email: "ander@test.invalid" }).where(eq(chefs.id, moved.id));
        await db.update(users).set({ status: "active" }).where(eq(users.id, mailedByColleague.userId!));
        return Response.json({ id: "first" });
      };
      return during();
    }),
  );
  await sent([first, withdrawn, archived, moved, mailedByColleague, last].map((chef) => chef.id));
  assert.deepEqual(mailed(), [last.email]);
  const [line] = await db.select().from(auditLog).where(eq(auditLog.action, "chefs.bulk_invited"));
  const outcomes = [[first, "mailed"], [withdrawn, "refused"], [archived, "refused"], [moved, "refused"], [mailedByColleague, "already"], [last, "mailed"]] as const;
  assert.deepEqual(line!.after, { results: outcomes.map(([{ id }, outcome]) => ({ id, outcome })) });
  const [closed] = await db.select().from(users).where(eq(users.id, withdrawn.userId!));
  assert.equal(closed!.status, "disabled");
  for (const chef of [archived, moved]) {
    assert.equal((await db.select().from(chefs).where(eq(chefs.id, chef.id)))[0]!.userId, null, `${chef.fullName} got no login`);
  }
});

test("a login with its own address gets its mail, also without an address on the profile", async () => {
  await signIn({ role: "planner" });
  const waiting = await makeUser({ kind: "chef", status: "invited", email: "wacht@test.invalid" });
  const missed = await makeUser({ kind: "chef", status: "active", email: "gemist@test.invalid" });
  await db.insert(auditLog).values({ action: "portal.invite_email_failed", resource: "users", resourceId: missed.id });
  const a = await makeChef({ fullName: "Anna Wacht", email: null, userId: waiting.id });
  const b = await makeChef({ fullName: "Bas Gemist", email: null, userId: missed.id });
  assert.match(await sent([a.id, b.id]), /Anna Wacht : de welkomstmail is verstuurd\. Bas Gemist : de welkomstmail is verstuurd\./);
  assert.deepEqual(mailed(), ["gemist@test.invalid", "wacht@test.invalid"]);
});

test("the own page of a chef offers what the login allows, also without an address on the profile", async () => {
  await signIn({ role: "planner" });
  const own = async (status?: "invited" | "active" | "disabled") => {
    const { id } = await makeChef({ email: null, ...(status && { userId: (await makeUser({ kind: "chef", status })).id }) });
    return words(await show(await ChefPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }), `/admin/business/chefs/${id}`));
  };
  const asks = /Vul eerst een e-mailadres in/;
  const waiting = await own("invited");
  assert.match(waiting, /Activeer \(stuur welkom-mail\)/);
  assert.doesNotMatch(waiting, asks);
  const working = await own("active");
  assert.match(working, /Toegang intrekken/);
  assert.doesNotMatch(working, asks);
  for (const status of [undefined, "disabled"] as const) assert.match(await own(status), asks, status ?? "no login");
});

test("a slow mail service: nobody new after four minutes, and who is left stays on the list", async (t) => {
  const actor = await signIn({ role: "planner" });
  const ids = [(await makeChef({ fullName: "Anna Een" })).id, (await makeChef({ fullName: "Bas Twee" })).id];
  const { group } = await previewInvites(ids, RIGHTS);
  const now = Date.now.bind(Date);
  t.mock.method(Date, "now", () => now() + (mails.length > 0 ? 250_000 : 0));
  const res = await inviteChefs({ ids, group, actorUserId: actor.id, rights: RIGHTS });
  assert.deepEqual(res, { ok: true, results: [{ id: ids[0], outcome: "mailed" }] });
  assert.deepEqual((await previewInvites(ids, RIGHTS)).now.map((chef) => chef.name), ["Bas Twee"]);
});

test("a login that does not work yet stays that way when the log cannot be written", async () => {
  const actor = await signIn({ role: "planner" });
  const chef = await makeChef({ userId: (await makeUser({ kind: "chef", status: "invited" })).id });
  const { group } = await previewInvites([chef.id], RIGHTS);
  await db.execute(sql`alter table audit_log add constraint no_activate check (action <> 'users.activate')`);
  try {
    const res = await inviteChefs({ ids: [chef.id], group, actorUserId: actor.id, rights: RIGHTS });
    assert.deepEqual(res, { ok: true, results: [{ id: chef.id, outcome: "refused" }] });
  } finally {
    await db.execute(sql`alter table audit_log drop constraint no_activate`);
  }
  assert.equal(mails.length, 0);
  assert.equal((await previewInvites([chef.id], RIGHTS)).now.length, 1);
});

test("a welcome mail that did not leave is seen, also when nobody could write down why", async () => {
  await signIn({ role: "planner" });
  const chef = await makeChef();
  mailService.refuse = "daily limit";
  await db.execute(sql`alter table audit_log add constraint no_note check (action <> 'portal.invite_email_failed')`);
  try {
    await sent([chef.id]);
  } finally {
    await db.execute(sql`alter table audit_log drop constraint no_note`);
  }
  assert.deepEqual((await previewInvites([chef.id], RIGHTS)).now.map((one) => one.again), [true]);
});

test("a mail that left counts, also when the try of a colleague failed after it", async () => {
  await signIn({ role: "planner" });
  const chef = await makeChef();
  await sent([chef.id]);
  const [{ userId }] = (await db.select({ userId: chefs.userId }).from(chefs).where(eq(chefs.id, chef.id))) as [{ userId: string }];
  await db.insert(auditLog).values({ action: "portal.invite_email_failed", resource: "users", resourceId: userId });
  assert.equal((await previewInvites([chef.id], RIGHTS)).now.length, 0);
  // Withdrawn and given back is a new start, with a new mail.
  await db.update(users).set({ status: "invited" }).where(eq(users.id, userId));
  mailService.refuse = "daily limit";
  await sent([chef.id]);
  assert.equal((await previewInvites([chef.id], RIGHTS)).now.length, 1);
});

test("who logged in since needs no welcome mail any more", async () => {
  await signIn({ role: "planner" });
  const login = await makeUser({ kind: "chef", status: "active" });
  const chef = await makeChef({ userId: login.id });
  // Before the access was withdrawn and given back.
  await db.insert(auditLog).values({ action: "auth.signin", resource: "users", resourceId: login.id, userId: login.id, createdAt: new Date("2026-01-05") });
  await db.insert(auditLog).values({ action: "portal.invite_email_failed", resource: "users", resourceId: login.id });
  assert.equal((await previewInvites([chef.id], RIGHTS)).now.length, 1);
  await db.insert(auditLog).values({ action: "auth.signin", resource: "users", resourceId: login.id, userId: login.id });
  assert.equal((await previewInvites([chef.id], RIGHTS)).now.length, 0);
});

test("a limited number at a time, and the next ones are ready after it", async () => {
  await signIn({ role: "planner" });
  const ids: string[] = [];
  for (let i = 0; i < INVITES_AT_ONCE + 2; i++) ids.push((await makeChef({ fullName: `Kok ${String(i).padStart(2, "0")}` })).id);
  const text = words((await opened(ids)).html);
  assert.match(text, new RegExp(`Krijgt een mail \\(${INVITES_AT_ONCE}\\)`));
  assert.match(text, /Na het versturen staan de volgende hier klaar: Kok 25, Kok 26\./);
  assert.match(await sent(ids), /Krijgt een mail \(2\) Kok 25/);
  assert.equal(mails.length, INVITES_AT_ONCE);
  await sent(ids);
  assert.equal(mails.length, INVITES_AT_ONCE + 2);
});

test("switched off, the page shows the list and sends nothing", async () => {
  await signIn({ role: "planner" });
  delete flags.BULK_INVITE_ENABLED;
  const chef = await makeChef({ fullName: "Anna Klaar" });
  const { html, send } = await opened([chef.id]);
  assert.match(words(html), /Samen uitnodigen staat nog uit.*Krijgt een mail \(1\) Anna Klaar/);
  assert.match(html, /<button[^>]* disabled=""/);
  assert.match(await send(), /Er is niets verstuurd: samen uitnodigen staat nog uit/);
  assert.equal(mails.length, 0);
});

test("who may see chefs but not change them invites nobody", async () => {
  await signIn({ role: "planner" });
  const { send } = await opened([(await makeChef()).id]);
  await signIn({ role: "reader", grants: ["chefs.read"] });
  assert.doesNotMatch(await redirectOf(send()), /gedaan/);
  assert.equal(mails.length, 0);
  assert.equal(await db.$count(auditLog, eq(auditLog.action, "chefs.bulk_invited")), 0);
});

test("while looking along as somebody else nobody is invited", async () => {
  const me = await signIn({ role: "owner" });
  const { send } = await opened([(await makeChef()).id]);
  cookieJar.set("cs_impersonate_target", "somebody");
  cookieJar.set("cs_impersonate_actor", me.id);
  assert.match(await send(), /terwijl je met iemand meekijkt/);
  assert.equal(mails.length, 0);
});

test("what is typed in the address is no more than that", async () => {
  await signIn({ role: "planner" });
  const client = await makeClient();
  assert.deepEqual(chosenChefs([client.id, client.id.toUpperCase(), "x", "' or 1=1"]), [client.id]);
  assert.match(words(await show(await invitePage({ chef: ["x"], gedaan: `x.mailed,${client.id}.mailed` }), "/admin")), /Je hebt nog niemand gekozen/);
  const many = Array.from({ length: MAX_CHOSEN + 1 }, () => crypto.randomUUID());
  assert.match(words(await show(await invitePage({ chef: many }), "/admin")), new RegExp(`Je koos ${MAX_CHOSEN + 1} chefs\\. Hier staan de eerste ${MAX_CHOSEN}`));
});

test("the list has a box for who has no login yet, and none for the others", async () => {
  await signIn({ role: "planner" });
  const none = await makeChef({ fullName: "Anna Zonder" });
  const waiting = await makeChef({ fullName: "Bas Wacht", userId: (await makeUser({ kind: "chef", status: "invited" })).id });
  const active = await makeChef({ fullName: "Cor Actief", userId: (await makeUser({ kind: "chef", status: "active" })).id });
  const withdrawn = await makeChef({ fullName: "Dirk Uit", userId: (await makeUser({ kind: "chef", status: "disabled" })).id });
  const html = await listPage();
  const boxes = [...html.matchAll(/<input[^>]*>/g)]
    .filter(([tag]) => tag.includes('form="uitnodigen"') && tag.includes('name="chef"'))
    .map(([tag]) => tag.match(/ value="([^"]*)"/)![1]);
  assert.deepEqual(boxes.sort(), [none.id, waiting.id].sort());
  assert.match(html, /<form (?=[^>]*id="uitnodigen")(?=[^>]*action="\/admin\/business\/chefs\/uitnodigen")/);

  const filtered = words(await listPage({ login: "none" }));
  assert.match(filtered, /Anna Zonder/);
  assert.match(filtered, /Bas Wacht/);
  for (const { fullName } of [active, withdrawn]) assert.ok(!filtered.includes(fullName), fullName);
});

test("who may only read chefs sees no boxes and nothing about logins", async () => {
  await signIn({ role: "reader", grants: ["chefs.read"] });
  await makeChef({ fullName: "Anna Zonder" });
  await makeChef({ fullName: "Cor Actief", userId: (await makeUser({ kind: "chef", status: "active" })).id });
  const html = await listPage({ login: "none" });
  assert.match(html, /Anna Zonder/);
  assert.match(html, /Cor Actief/, "the filter on logins does nothing for this reader");
  assert.doesNotMatch(html, /uitnodigen|uit te nodigen|Geen login/);
});
