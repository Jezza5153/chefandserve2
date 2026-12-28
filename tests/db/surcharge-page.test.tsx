/** The office fills in the surcharges: a percentage as it was typed, and what does and does not follow from it. */
import assert from "node:assert/strict";
import { test } from "node:test";

import SurchargesPage from "@/app/(admin)/admin/business/toeslagen/page";
import type { AnswerAction } from "@/components/forms/AnswerForm";
import { db } from "@/lib/db/client";
import { auditLog, surchargeRules } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { redirectOf, signIn } from "../_support/factories";
import { actionOf, show, words } from "./_chef-portal";
import { form } from "./_hours";

useDatabase();

const page = (query: { ok?: string } = {}) => SurchargesPage({ searchParams: Promise.resolve(query) });
const text = async () => words(await show(await page(), "/admin/business/toeslagen"));
const night = {
  code: "nacht", label: "Nachttoeslag", kind: "time_window", start: "00:00", eind: "06:00",
  clientPct: "0", chefPct: "0", priority: "0", enabled: "on",
};
/** The sentence the form answers with, or where it goes after saving. */
async function save(fields: Record<string, string>): Promise<string> {
  const action = actionOf(await page(), { button: "Opslaan" }) as unknown as AnswerAction;
  return action(null, form({ ...night, ...fields })).catch((e) => redirectOf(Promise.reject(e))) as Promise<string>;
}

test("a percentage is stored and shown as it was typed", async () => {
  await signIn({ role: "owner" });
  assert.match(await save({ clientPct: "12,25", chefPct: "8.5 %" }), /ok=1/);
  const [rule, ...more] = await db.select().from(surchargeRules);
  assert.equal(more.length, 0);
  assert.deepEqual([rule!.clientPctBps, rule!.chefPctBps, rule!.enabled], [1225, 850, true]);
  assert.match(await text(), /klant \+12,25% · chef \+8,5%/);

  // An empty field is no surcharge for that side.
  assert.match(await save({ clientPct: "", chefPct: "10" }), /ok=1/);
  const [changed] = await db.select().from(surchargeRules);
  assert.deepEqual([changed!.clientPctBps, changed!.chefPctBps], [0, 1000]);
});

test("what is no percentage is not saved, and the form says which field and why", async () => {
  await signIn({ role: "owner" });
  for (const [fields, why] of [
    [{ clientPct: "vijftig" }, /^Toeslag klant: dit is geen percentage/],
    [{ chefPct: "12,255" }, /^Toeslag chef: een percentage heeft hooguit twee cijfers/],
    [{ clientPct: "-5" }, /^Toeslag klant: een percentage onder nul/],
    [{ clientPct: "x", chefPct: "y" }, /Toeslag klant: .* Toeslag chef: /],
    [{ clientPct: "250" }, /Meer dan 200%/],
    [{ clientPct: "50", start: "zes uur" }, /Vul een begin- en eindtijd in/],
  ] as const) {
    assert.match(await save(fields), why);
  }
  assert.equal((await db.select().from(surchargeRules)).length, 0);
  assert.equal((await db.select().from(auditLog)).length, 0);
});

test("rules that could both count at one moment without a clear winner get a warning", async () => {
  await signIn({ role: "owner" });
  const sunday = { code: "zondag", label: "Zondagtoeslag", kind: "weekday", weekdays: "7", clientPct: "100", chefPct: "100" };
  await save({ clientPct: "50" });
  assert.doesNotMatch(await text(), /dezelfde prioriteit/);
  await save(sunday);
  assert.match(await text(), /Twee regels hebben dezelfde prioriteit\./);
  await save({ ...sunday, priority: "5" });
  assert.doesNotMatch(await text(), /dezelfde prioriteit/);
});

test("saving without the tick says that the rule is off", async () => {
  await signIn({ role: "owner" });
  await save({ clientPct: "50" });
  // The form starts empty, so a change of the percentage can switch a rule off.
  assert.match(await save({ clientPct: "60", enabled: "" }), /ok=uit/);
  assert.equal((await db.select().from(surchargeRules))[0]!.enabled, false);
  assert.match(words(await show(await page({ ok: "uit" }), "/admin/business/toeslagen")), /De regel staat uit: er komt nu geen toeslag bij/);
});

test("the page says where a surcharge goes by itself and where it does not", async () => {
  await signIn({ role: "owner" });
  assert.match(await text(), /Er staat geen toeslag aan\./);
  await save({ clientPct: "50" });
  const page = await text();
  assert.doesNotMatch(page, /Er staat geen toeslag aan\./);
  assert.match(page, /geldt voor uren die je daarna goedkeurt/);
  assert.match(page, /Gaat vanzelf mee .*Verdiensten.*loonrun.*de factuur aan de klant.* Gaat nog niet vanzelf mee /);
  assert.match(page, /de uren in het portaal van chef en klant: bij goedgekeurde uren staat het bedrag met toeslag/);
  assert.match(page, /Gaat nog niet vanzelf mee .*de rapportages en de schatting van het vakantiegeld/);
  assert.doesNotMatch(page, /komt op de factuur/);
  assert.match(page, /Als feestdag tellen Nieuwjaarsdag, .* Eerste Paasdag, Eerste Pinksterdag en Bevrijdingsdag tellen niet mee/);
});
