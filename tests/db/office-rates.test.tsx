/** An amount or percentage typed in an office form: "42,50" is stored as 42,50, and anything else is refused. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";

import ChefPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import MoneyPage from "@/app/(admin)/admin/business/money-assumptions/page";
import ShiftPage from "@/app/(admin)/admin/business/shifts/[id]/page";
import NewShiftPage from "@/app/(admin)/admin/business/shifts/new/page";
import RatesPage from "@/app/(admin)/admin/business/tarieven/page";
import NewTemplatePage from "@/app/(admin)/admin/business/templates/new/page";
import TemplatePage from "@/app/(admin)/admin/business/templates/[id]/page";
import { getMoneyAssumptions } from "@/lib/business-settings";
import { db } from "@/lib/db/client";
import { chefs, shifts, shiftTemplates } from "@/lib/db/schema";
import { getTariefkaart, setTariefkaart } from "@/lib/domain/rate-card";
import { SHIFT_ROLE_VALUES } from "@/lib/domain/shifts";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, redirectOf, signIn } from "../_support/factories";
import { actionOf, show, words } from "./_chef-portal";

useDatabase();

const search = Promise.resolve({});
const at = (id: string) => ({ params: Promise.resolve({ id }), searchParams: search });

/** Send a form: the sentence it answers with, or where it goes after saving. */
const send = (page: unknown, form: { button: string } | { prop: string }, fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  const action = actionOf(page, form) as unknown as (was: null, form: FormData) => Promise<string>;
  return action(null, data).catch((e) => redirectOf(Promise.reject(e)));
};

/** What stands in a field. */
const valueOf = (html: string, name: string) => html.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`))![0].match(/ value="([^"]*)"/)?.[1] ?? "";

/** Not an amount, and what the form says about it. */
const WRONG_AMOUNTS = [
  ["veertig", /dit is geen bedrag/],
  ["42,505", /twee cijfers achter de komma/],
  ["-5", /./],
  ["0", /boven nul/],
] as const;

/* ----- a new shift --------------------------------------------------------- */

const shiftFields = (clientId: string) => ({
  clientId, roleNeeded: "sous_chef", headcount: "1", startsAt: "2027-07-10T17:00", endsAt: "2027-07-11T01:00",
});

test("a new shift gets the rates that were typed, with a comma or a point", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  await send(await NewShiftPage({ searchParams: search }), { button: "Shift opslaan" }, {
    ...shiftFields(client.id), clientRateEur: "42,50", chefRateEur: "€ 28.75",
  });
  const [shift] = await db.select().from(shifts);
  assert.deepEqual([shift!.clientRateCents, shift!.chefRateCents], [4250, 2875]);
  assert.match(words(await show(await ShiftPage(at(shift!.id)), "/admin/business/shifts")), /Tarief klant €42[.,]50/);
});

test("a new shift with a wrong rate is not saved, and the answer names the field", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  for (const [typed, why] of WRONG_AMOUNTS) {
    const answer = await send(await NewShiftPage({ searchParams: search }), { button: "Shift opslaan" }, {
      ...shiftFields(client.id), clientRateEur: typed, chefRateEur: "28",
    });
    assert.match(answer, /^Tarief klant: /, typed);
    assert.match(answer, why, typed);
  }
  assert.equal((await db.select().from(shifts)).length, 0);
});

test("an empty rate on a new shift becomes the standard rate, and the form says so", async () => {
  const owner = await signIn({ role: "owner" });
  await setTariefkaart({ sous_chef: { klantCents: 4600, chefCents: 3100 } }, owner.id);
  const client = await makeClient();
  const page = await NewShiftPage({ searchParams: search });
  assert.match(words(await show(page, "/admin/business/shifts/new")), /Laat je een tarief leeg, dan vullen we het standaardtarief/);
  await send(page, { button: "Shift opslaan" }, { ...shiftFields(client.id), clientRateEur: "", chefRateEur: "" });
  const [shift] = await db.select().from(shifts);
  assert.deepEqual([shift!.clientRateCents, shift!.chefRateCents], [4600, 3100]);
});

/* ----- a template ---------------------------------------------------------- */

const templateFields = (clientId: string) => ({
  clientId, roleNeeded: "roomservice", dayOfWeek: "5", headcount: "2", startsAtTime: "17:00", endsAtTime: "01:00", horizonDays: "56",
});

test("a template keeps the rates that were typed, and is refused with a wrong one", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  const page = () => NewTemplatePage({ searchParams: Promise.resolve({ clientId: client.id }) });
  const save = async (fields: Record<string, string>) => send(await page(), { prop: "action" }, { ...templateFields(client.id), ...fields });

  for (const [typed, why] of WRONG_AMOUNTS) {
    const answer = await save({ chefRateEur: typed, clientRateEur: "42,50" });
    assert.match(answer, /^Chef-tarief: /, typed);
    assert.match(answer, why, typed);
  }
  assert.equal((await db.select().from(shiftTemplates)).length, 0);

  assert.match(await save({ chefRateEur: "28,75", clientRateEur: "42,50" }), /\?ok=created$/);
  const [saved] = await db.select().from(shiftTemplates);
  assert.deepEqual([saved!.chefRateCents, saved!.clientRateCents, saved!.headcount], [2875, 4250, 2]);
  assert.match(words(await show(await TemplatePage(at(saved!.id)), "/admin/business/templates")), /42,50/);
  assert.match(await save({}), /^Deze vaste shift is er al/);
  assert.equal((await db.select().from(shiftTemplates)).length, 1);
});

test("a template can be for every role a shift can have", async () => {
  await signIn({ role: "owner" });
  const html = await show(await NewTemplatePage({ searchParams: Promise.resolve({ clientId: (await makeClient()).id }) }), "/admin");
  const select = html.match(/<select[^>]*name="roleNeeded"[\s\S]*?<\/select>/)![0];
  const offered = [...select.matchAll(/<option[^>]*value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(offered.sort(), [...SHIFT_ROLE_VALUES].sort());
});

/* ----- a chef -------------------------------------------------------------- */

test("the rates of a chef are saved as typed and stand in the form again", async () => {
  await signIn({ role: "owner" });
  const chef = await makeChef();
  const save = async (from: string, to: string) =>
    send(await ChefPage(at(chef.id)), { prop: "updateBasics" }, { fullName: chef.fullName, hourlyRateMinEur: from, hourlyRateMaxEur: to });
  const saved = async () => {
    const [row] = await db.select().from(chefs).where(eq(chefs.id, chef.id));
    return [row!.hourlyRateMinCents, row!.hourlyRateMaxCents];
  };

  assert.match(await save("27,5", "42.50"), /\?ok=saved$/);
  assert.deepEqual(await saved(), [2750, 4250]);
  const html = await show(await ChefPage(at(chef.id)), "/admin/business/chefs");
  assert.deepEqual([valueOf(html, "hourlyRateMinEur"), valueOf(html, "hourlyRateMaxEur")], ["27,50", "42,50"]);

  assert.equal(await save("45", "42,50"), "Tarief van: dit is hoger dan 'Tarief tot'.");
  for (const [typed, why] of WRONG_AMOUNTS) {
    const answer = await save("20", typed);
    assert.match(answer, /^Tarief tot: /, typed);
    assert.match(answer, why, typed);
  }
  assert.deepEqual(await saved(), [2750, 4250], "a refused form changes nothing");
});

/* ----- the standard rates -------------------------------------------------- */

test("standard rates: a row with one side is refused by name, and nothing is saved", async () => {
  await signIn({ role: "owner" });
  const save = async (fields: Record<string, string>) => send(await RatesPage({ searchParams: search }), { button: "Opslaan" }, fields);
  const whole = { chef_de_partie_klant: "44", chef_de_partie_chef: "30,50" };

  assert.equal(await save({ ...whole, sous_chef_klant: "46,00" }), "Sous-chef, chef per uur: vul dit ook in, of maak allebei leeg.");
  assert.equal(await save({ ...whole, sous_chef_chef: "31" }), "Sous-chef, klant per uur: vul dit ook in, of maak allebei leeg.");
  for (const [typed, why] of WRONG_AMOUNTS) {
    const answer = await save({ ...whole, sous_chef_klant: typed, sous_chef_chef: "31" });
    assert.match(answer, /^Sous-chef, klant per uur: /, typed);
    assert.match(answer, why, typed);
  }
  assert.deepEqual(await getTariefkaart(), {});

  assert.match(await save({ ...whole, sous_chef_klant: "46,00", sous_chef_chef: "31.25" }), /\?ok=1$/);
  assert.deepEqual(await getTariefkaart(), {
    chef_de_partie: { klantCents: 4400, chefCents: 3050 },
    sous_chef: { klantCents: 4600, chefCents: 3125 },
  });
  const html = await show(await RatesPage({ searchParams: Promise.resolve({ ok: "1" }) }), "/admin/business/tarieven");
  assert.deepEqual([valueOf(html, "chef_de_partie_chef"), valueOf(html, "sous_chef_chef")], ["30,50", "31,25"]);
  assert.match(html, /role="status"/);
});

/* ----- the percentages ----------------------------------------------------- */

const PERCENTAGES = {
  vacationPct: "8,33", payrollEffectiveTaxPct: "20", noKortingExtraPct: "10", zzpIncomeTaxReservePct: "30",
  zzpZvwPct: "5,26", vatPct: "21", employerChargesPct: "12.5",
};

test("percentages take a comma and a point, and a wrong or empty one is refused by name", async () => {
  await signIn({ role: "owner" });
  const save = async (fields: Record<string, string>) =>
    send(await MoneyPage({ searchParams: search }), { button: "Opslaan" }, { ...PERCENTAGES, ...fields });
  const before = await getMoneyAssumptions();

  assert.match(await save({ vatPct: "eenentwintig" }), /^BTW: /);
  assert.match(await save({ vatPct: "" }), /^BTW: vul een percentage in/);
  for (const tooMuch of ["150", "2100"]) assert.match(await save({ vatPct: tooMuch }), /^BTW: /);
  assert.deepEqual(await getMoneyAssumptions(), before);

  assert.match(await save({}), /\?ok=1$/);
  const after = await getMoneyAssumptions();
  assert.deepEqual([after.vacationPct, after.zzpZvwPct, after.employerChargesPct], [8.33, 5.26, 12.5]);
  const html = await show(await MoneyPage({ searchParams: search }), "/admin/business/money-assumptions");
  assert.deepEqual([valueOf(html, "vacationPct"), valueOf(html, "employerChargesPct")], ["8,33", "12,5"]);
});
