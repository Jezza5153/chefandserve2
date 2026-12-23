/** Settings of the business, such as standard rates and money assumptions, when more than one person saves them. */
import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { eq } from "drizzle-orm";

import MoneyPage from "@/app/(admin)/admin/business/money-assumptions/page";
import RatesPage from "@/app/(admin)/admin/business/tarieven/page";
import { getMoneyAssumptions, setSettingValue } from "@/lib/business-settings";
import { db } from "@/lib/db/client";
import { auditLog, businessSettings } from "@/lib/db/schema";
import { getTariefkaart } from "@/lib/domain/rate-card";
import { MONEY_ASSUMPTIONS } from "@/lib/money";
import { VIEW_AS_ACTOR, VIEW_AS_SID, VIEW_AS_TARGET } from "@/lib/viewing-as";

import { useDatabase } from "../_support/db";
import { redirectOf, signIn } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { actionOf, show, words } from "./_chef-portal";
import { whileWaitingFor } from "./_while-waiting";

useDatabase();

type Query = Record<string, string>;
type Typed = Record<string, string>;
type Page = (props: { searchParams: Promise<Query> }) => Promise<unknown>;

/** The page as somebody has it open, also when others save after that. */
async function open(Page: Page, query: Query = {}) {
  const page = await Page({ searchParams: Promise.resolve(query) });
  const html = await show(page as never, "/admin/business");
  const shown: Typed = {};
  for (const [input] of html.matchAll(/<input[^>]*>/g)) {
    const name = input.match(/ name="([^"]*)"/)?.[1];
    if (name) shown[name] = input.match(/ value="([^"]*)"/)?.[1] ?? "";
  }
  for (const [, name, text] of html.matchAll(/<textarea[^>]* name="([^"]*)"[^>]*>([^<]*)</g)) {
    shown[name!] = text!.replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
  }
  return {
    text: words(html),
    shown,
    /** Press 'Opslaan' with these fields typed over: the address it goes to, or the sentence that says why not. */
    save: async (typed: Typed = {}) => {
      const form = new FormData();
      for (const [name, value] of Object.entries({ ...shown, ...typed })) form.set(name, value);
      const press = actionOf(page, { button: "Opslaan" }) as unknown as (was: null, form: FormData) => Promise<string>;
      const answer = await press(null, form).catch((e) => redirectOf(Promise.reject(e)));
      return answer.replace(/\u00a0/g, " ");
    },
  };
}
const rates = (query?: Query) => open(RatesPage as Page, query);
const money = (query?: Query) => open(MoneyPage as Page, query);
/** What the page says at the address the save went to. */
const after = async (page: typeof rates, address: string) => (await page(Object.fromEntries(new URL(address, "https://app.test.invalid").searchParams))).text;

const stored = async (key: string) => (await db.select().from(businessSettings).where(eq(businessSettings.key, key)))[0]?.value;
const store = (key: string, value: object) =>
  db.insert(businessSettings).values({ key, value }).onConflictDoUpdate({ target: businessSettings.key, set: { value } });

const COMMIS = { klantCents: 3_825, chefCents: 2_610 };
const SOUS = { klantCents: 4_600, chefCents: 3_125 };
const START = { commis: COMMIS, sous_chef: SOUS };

/* ----- standard rates ------------------------------------------------------- */

test("two owners each change another rate: both count, and the second one hears what the first one changed", async () => {
  await store("rate_card", START);
  const first = await signIn({ role: "owner" });
  const [a, b] = [await rates(), await rates()];
  assert.equal(await a.save({ sous_chef_klant: "48,00" }), "/admin/business/tarieven?ok=1");

  const address = await b.save({ commis_chef: "27,05" });
  assert.deepEqual(await getTariefkaart(), { commis: { ...COMMIS, chefCents: 2_705 }, sous_chef: { ...SOUS, klantCents: 4_800 } });
  const said = await after(rates, address);
  assert.match(said, /Opgeslagen\./);
  assert.match(said, /ook gewijzigd nadat je deze pagina opende: Sous-chef, klant per uur \(nu € 48,00\)/);
  assert.doesNotMatch(said.split("Functie")[0]!, /Commis/, "not what this person changed");

  const log = await db.select().from(auditLog).orderBy(auditLog.createdAt);
  assert.deepEqual(log.map((l) => [l.userId, l.before, l.after]), [
    [first.id, { sous_chef_klant: 4_600 }, { sous_chef_klant: 4_800 }],
    [first.id, { commis_chef: 2_610 }, { commis_chef: 2_705 }],
  ]);
});

test("the two amounts of one role: each owner changes one, and both count", async () => {
  await store("rate_card", START);
  await signIn({ role: "owner" });
  const [a, b] = [await rates(), await rates()];
  await a.save({ sous_chef_klant: "48" });
  await b.save({ sous_chef_chef: "32,50" });
  assert.deepEqual(await getTariefkaart(), { commis: COMMIS, sous_chef: { klantCents: 4_800, chefCents: 3_250 } });
});

test("both change the same amount: the second one is told, nothing is saved, and a new page works", async () => {
  await store("rate_card", START);
  await signIn({ role: "owner" });
  const [a, b] = [await rates(), await rates()];
  await a.save({ sous_chef_klant: "48" });
  const said = await b.save({ sous_chef_klant: "47", commis_klant: "39" });
  assert.match(said, /^Er is niets opgeslagen\. .*Sous-chef, klant per uur \(was € 46,00, nu € 48,00\).*Laad de pagina opnieuw/);
  assert.doesNotMatch(said, /Commis/);
  assert.deepEqual(await getTariefkaart(), { ...START, sous_chef: { ...SOUS, klantCents: 4_800 } });
  assert.equal((await db.select().from(auditLog)).length, 1);

  assert.match(await (await rates()).save({ sous_chef_klant: "47", commis_klant: "39" }), /\?ok=1$/);
  assert.deepEqual(await getTariefkaart(), { commis: { ...COMMIS, klantCents: 3_900 }, sous_chef: { ...SOUS, klantCents: 4_700 } });
});

test("both type the same new amount: that is no problem", async () => {
  await store("rate_card", START);
  await signIn({ role: "owner" });
  const [a, b] = [await rates(), await rates()];
  await a.save({ sous_chef_klant: "48" });
  assert.match(await b.save({ sous_chef_klant: "48,00", commis_klant: "39" }), /\?ok=1$/);
  assert.deepEqual(await getTariefkaart(), { commis: { ...COMMIS, klantCents: 3_900 }, sous_chef: { ...SOUS, klantCents: 4_800 } });
});

test("a rate that was emptied is gone, and an older page does not bring it back", async () => {
  await store("rate_card", START);
  await signIn({ role: "owner" });
  const [a, b] = [await rates(), await rates()];
  await a.save({ sous_chef_klant: "", sous_chef_chef: "" });
  assert.deepEqual(await stored("rate_card"), { commis: COMMIS });

  const said = await after(rates, await b.save({ commis_klant: "39" }));
  assert.deepEqual(await stored("rate_card"), { commis: { ...COMMIS, klantCents: 3_900 } });
  assert.match(said, /Sous-chef, klant per uur \(nu leeg\); Sous-chef, chef per uur \(nu leeg\)/);
  assert.match(said, /1 functie heeft nu een norm/);
});

test("one empties a role and the other changes it: never half a rate, whoever is first", async () => {
  await signIn({ role: "owner" });
  const emptied: Typed = { sous_chef_klant: "", sous_chef_chef: "" };
  const changes: Typed[] = [{ sous_chef_klant: "48" }, { sous_chef_chef: "32" }];
  for (const changed of changes) {
    for (const [first, second] of [[emptied, changed], [changed, emptied]] as const) {
      await store("rate_card", START);
      const [a, b] = [await rates(), await rates()];
      await a.save(first);
      const between = await stored("rate_card");
      assert.match(await b.save(second), /^Er is niets opgeslagen\./);
      assert.deepEqual(await stored("rate_card"), between);
    }
  }
});

test("both fill in a role that was empty: the second one is told", async () => {
  await signIn({ role: "owner" });
  const [a, b] = [await rates(), await rates()];
  await a.save({ host_klant: "36", host_chef: "24" });
  assert.match(await b.save({ host_klant: "36", host_chef: "25" }), /Host, chef per uur \(was leeg, nu € 24,00\)/);
  assert.deepEqual(await getTariefkaart(), { host: { klantCents: 3_600, chefCents: 2_400 } });
});

test("what nobody touched stays exactly as it was stored, also what this page does not show", async () => {
  const other = { klantCents: 5_501, chefCents: 3_999, note: "afspraak" };
  const old = { klantCents: 4_000 };
  await store("rate_card", { ...START, commis: { ...COMMIS, note: "afspraak" }, other, runner: old });
  await signIn({ role: "owner" });
  await (await rates()).save({ sous_chef_klant: "48", commis_klant: "39" });
  assert.deepEqual(await stored("rate_card"), {
    commis: { ...COMMIS, klantCents: 3_900, note: "afspraak" }, sous_chef: { ...SOUS, klantCents: 4_800 }, other, runner: old,
  });
});

test("a form without some of the roles empties none of them", async () => {
  await store("rate_card", START);
  await signIn({ role: "owner" });
  const press = actionOf(await RatesPage({ searchParams: Promise.resolve({}) }), { button: "Opslaan" }) as unknown as (was: null, form: FormData) => Promise<string>;
  const part = new FormData();
  part.set("commis_klant", "39");
  part.set("commis_chef", "26,10");
  assert.match(await redirectOf(press(null, part)), /\?ok=1$/);
  assert.deepEqual(await getTariefkaart(), { ...START, commis: { ...COMMIS, klantCents: 3_900 } });
});

test("nothing changed: the page says so, and nothing is written", async () => {
  await store("rate_card", START);
  await signIn({ role: "owner" });
  const [a, b] = [await rates(), await rates()];
  assert.match(await after(rates, await a.save()), /Er is niets gewijzigd/);
  assert.equal((await db.select().from(auditLog)).length, 0);

  await a.save({ sous_chef_klant: "48" });
  assert.match(await after(rates, await b.save()), /Er is niets gewijzigd.* Sous-chef, klant per uur \(nu € 48,00\)/);
  assert.deepEqual(await getTariefkaart(), { ...START, sous_chef: { ...SOUS, klantCents: 4_800 } });
});

test("sent a second time, because the first answer never came: the page says that it already stood there", async () => {
  await store("rate_card", START);
  await signIn({ role: "owner" });
  const page = await rates();
  await page.save({ sous_chef_klant: "48" });
  assert.match(await after(rates, await page.save({ sous_chef_klant: "48" })), /wat je invulde, stond er al\./);
  assert.equal((await db.select().from(auditLog)).length, 1);
});

test("saved at the same moment: both count, also when they are the first rates ever", async () => {
  await signIn({ role: "owner" });
  const [a, b] = [await rates(), await rates()];
  await Promise.all([a.save({ commis_klant: "38,25", commis_chef: "26,10" }), b.save({ sous_chef_klant: "46", sous_chef_chef: "31,25" })]);
  assert.deepEqual(await getTariefkaart(), START);

  // Somebody else is done while this save waits for its turn.
  const page = await rates();
  await whileWaitingFor(
    "business_settings",
    (tx) => tx.update(businessSettings).set({ value: { ...START, commis: { ...COMMIS, klantCents: 4_100 } } }).where(eq(businessSettings.key, "rate_card")),
    () => page.save({ sous_chef_chef: "33" }),
  );
  assert.deepEqual(await getTariefkaart(), { commis: { ...COMMIS, klantCents: 4_100 }, sous_chef: { ...SOUS, chefCents: 3_300 } });
});

test("an address somebody made up shows no text of theirs", async () => {
  await store("rate_card", START);
  await signIn({ role: "owner" });
  const { text } = await rates({ ok: "1", ook: "sous_chef_klant,<b>Bel 0900</b>,constructor,other_klant" });
  assert.match(text, /opende: Sous-chef, klant per uur \(nu € 46,00\)\./);
  assert.doesNotMatch(text, /0900|constructor|other_klant/);
  assert.doesNotMatch((await rates({ ok: "1", ook: "constructor" })).text, /ook gewijzigd/);
});

/* ----- money assumptions ---------------------------------------------------- */

test("two owners each change another percentage: both count, and the second one hears it", async () => {
  await signIn({ role: "owner" });
  const [a, b] = [await money(), await money()];
  await a.save({ employerChargesPct: "32,5" });
  const said = await after(money, await b.save({ vacationPct: "8,33", source: "Onze eigen berekening" }));
  const now = await getMoneyAssumptions();
  assert.deepEqual([now.employerChargesPct, now.vacationPct, now.source], [32.5, 8.33, "Onze eigen berekening"]);
  assert.match(said, /ook gewijzigd nadat je deze pagina opende: Werkgeverslasten bovenop cheftarief \(indicatie\) \(nu 32,5%\)/);

  const [last] = (await db.select().from(auditLog).orderBy(auditLog.createdAt)).slice(-1);
  assert.equal((last!.before as { vacationPct: number }).vacationPct, 8);
  assert.equal("employerChargesPct" in (last!.after as object), false);
});

test("both change the same percentage or explanation: the second one is told and nothing is saved", async () => {
  await signIn({ role: "owner" });
  const [a, b] = [await money(), await money()];
  await a.save({ vatPct: "9", source: "Tabel van januari" });
  const between = await stored("money_assumptions");
  assert.match(await b.save({ vatPct: "19", zzpZvwPct: "5" }), /^Er is niets opgeslagen\. .*BTW \(was 21%, nu 9%\)/);
  assert.match(await b.save({ source: "Tabel van februari" }), /^Er is niets opgeslagen\. .*Bron \/ toelichting/);
  assert.deepEqual(await stored("money_assumptions"), between);
});

test("an explanation that was emptied is gone: ours stands there again, and the percentages stay", async () => {
  await signIn({ role: "owner" });
  await (await money()).save({ source: "Tabel van januari", vatPct: "9" });
  const [a, b] = [await money(), await money()];
  for (const page of [a, b]) assert.match(await page.save({ source: "" }), /\?ok=1/);
  const now = await getMoneyAssumptions();
  assert.deepEqual([now.source, now.vatPct], [MONEY_ASSUMPTIONS.source, 9]);
  assert.equal("source" in ((await stored("money_assumptions")) as object), false);
});

test("saving without a change says: looked at today", async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-31T22:30:00Z") });
  await signIn({ role: "owner" });
  const page = await money();
  // Half an hour later it is another year, with another minimum wage by law.
  mock.timers.setTime(new Date("2026-12-31T23:30:00Z").getTime());
  const said = await after(money, await page.save());
  assert.match(said, /Opgeslagen\. .*1 januari 2027/);
  assert.doesNotMatch(said, /ook gewijzigd/);
  assert.deepEqual(await stored("money_assumptions"), { lastUpdated: "2027-01-01" });
});

test("a percentage nobody touched stays exactly the same, however it was once stored", async () => {
  await store("money_assumptions", { vacationPct: 8.333, vatPct: 21, somethingElse: 1 });
  await signIn({ role: "owner" });
  const page = await money();
  assert.equal(page.shown.vacationPct, "8,333");
  assert.match(await page.save({ vatPct: "9" }), /\?ok=1$/);
  const { vacationPct, vatPct, somethingElse } = (await stored("money_assumptions")) as Record<string, number>;
  assert.deepEqual([vacationPct, vatPct, somethingElse], [8.333, 9, 1]);
});

test("the page shows what stands there now, also when another server saved it a moment ago", async () => {
  await signIn({ role: "owner" });
  assert.equal((await money()).shown.vatPct, "21");
  await store("money_assumptions", { vatPct: 9 });
  assert.equal((await money()).shown.vatPct, "9");
});

test("an explanation that is too long is refused, not cut off", async () => {
  await signIn({ role: "owner" });
  assert.match(await (await money()).save({ source: "a".repeat(501), vatPct: "9" }), /^Bron \/ toelichting: dit is te lang/);
  assert.equal(await stored("money_assumptions"), undefined);
  assert.match(await (await money()).save({ source: "a".repeat(500) }), /\?ok=1$/);
});

/* ----- who may do this ------------------------------------------------------ */

test("somebody without the right to change settings cannot save on either page, also not from one that is open", async () => {
  await signIn({ role: "owner", grants: ["settings.write"] });
  const [card, assumptions] = [await rates(), await money()];
  await signIn({ role: "planner" });
  assert.doesNotMatch(await card.save({ host_klant: "36", host_chef: "24" }), /ok=/);
  assert.doesNotMatch(await assumptions.save({ vatPct: "9" }), /ok=/);
  assert.deepEqual(await db.select().from(businessSettings), []);
  for (const Page of [RatesPage, MoneyPage]) await redirectOf(Page({ searchParams: Promise.resolve({}) }));
});

test("somebody who looks along as an owner: the log says who really saved it", async () => {
  const owner = await signIn({ role: "owner" });
  const admin = await signIn({ role: "super_admin", grants: [] });
  cookieJar.set(VIEW_AS_ACTOR, admin.id);
  cookieJar.set(VIEW_AS_TARGET, owner.id);
  cookieJar.set(VIEW_AS_SID, "session-1");
  assert.match(await (await rates()).save({ host_klant: "36", host_chef: "24" }), /\?ok=1$/);
  const [line] = await db.select().from(auditLog);
  assert.deepEqual([line!.userId, line!.impersonatorUserId], [owner.id, admin.id]);
  assert.deepEqual(line!.after, { _imp: "session-1", host_klant: 3_600, host_chef: 2_400 });
  assert.equal((await db.select().from(businessSettings))[0]!.updatedBy, owner.id);
});

/* ----- other settings ------------------------------------------------------- */

test("two parts of one setting, saved at the same moment: both stay", async () => {
  const { id } = await signIn({ role: "owner" });
  await store("daily_briefing", { hour: 7, enabled: false });
  await Promise.all([
    setSettingValue("daily_briefing", { enabled: true }, id),
    setSettingValue("daily_briefing", { lastSentDate: "2026-12-23" }, id),
  ]);
  assert.deepEqual(await stored("daily_briefing"), { hour: 7, enabled: true, lastSentDate: "2026-12-23" });
});
