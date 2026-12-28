/** The short texts around an answer: what the assistant does now, and what the buttons on a card say. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ActionCard } from "@/lib/ai/runtime/action-card";
import { whenTicked, withDraft, wordsFor } from "@/lib/ai/runtime/card-words";
import { doing } from "@/lib/ai/runtime/doing";
import { buildRegistry } from "@/lib/ai/tools";
import type { RiskTier } from "@/lib/ai/types";

const tool = (title: string, risk: RiskTier = "read") => ({ title, risk });
const card = (more: Partial<ActionCard> = {}): ActionCard => ({
  title: "Contact vastleggen met Chef Een",
  risk: "outbound",
  lines: [],
  recipients: [],
  undo: { can: false },
  ...more,
});

test("what the assistant does is a short line in Dutch", () => {
  const lines = {
    "Diensten opzoeken": "Zoekt diensten op",
    "Chefs zoeken op betekenis": "Zoekt chefs op",
    "Doorzoek wat we weten (notities & contact)": "Doorzoekt wat we weten",
    "Herinneringen tonen": "Leest herinneringen",
    "Uren die op goedkeuring wachten": "Leest uren die op goedkeuring wachten",
    "Mijn uren": "Leest je uren",
    "Onze diensten": "Leest jullie diensten",
    "AI-feedback terugkijken": "Leest AI-feedback",
    "Wat staat er vandaag op mijn agenda": "Zoekt uit: wat staat er vandaag op je agenda",
  };
  for (const [title, line] of Object.entries(lines)) assert.equal(doing([tool(title)]), line);
  assert.equal(doing([tool("Uren goedkeuren", "financial")]), "Zet klaar: uren goedkeuren");
  assert.equal(doing([tool("Onthouden", "self")]), "Voert uit: onthouden");
  assert.equal(doing([]), "Denkt na");
});

test("several things at once are one line, and the same thing twice counts once", () => {
  const chefs = tool("Chefs opzoeken");
  assert.equal(doing([chefs, chefs]), "Zoekt chefs op");
  assert.equal(doing([chefs, tool("Mijn uren")]), "Zoekt chefs op, en nog 1 ding");
  assert.equal(doing([chefs, tool("Mijn uren"), tool("Dagstart")]), "Zoekt chefs op, en nog 2 dingen");
});

test("every tool has a line without its name", () => {
  for (const each of buildRegistry().list()) {
    const line = doing([each]);
    assert.ok(/^(Zoekt|Doorzoekt|Leest|Zet klaar|Voert uit)\b/.test(line) && !line.includes(each.name), line);
  }
});

test("a button counts who gets a message, without the copy for the office", () => {
  const recipients = ["Chef Een <een@test.invalid>", "Chef Twee <twee@test.invalid>", "Kopie: kantoor@test.invalid"];
  assert.equal(wordsFor("email.send_to_chef", {}, card({ recipients })).yes, "Verstuur naar 2 ontvangers");
  assert.equal(wordsFor("email.send", {}, card({ recipients: recipients.slice(1) })).yes, "Verstuur naar 1 ontvanger");
  // More than sending happens, so the title says it.
  assert.equal(wordsFor("placements.cancel", {}, card({ title: "Plaatsing annuleren", recipients })).yes, "Plaatsing annuleren");
});

test("money and a mail to many people ask twice, the rest once", () => {
  const lines = [{ label: "Chef", value: "Chef Een" }, { label: "Dienst", value: "maandag 12 oktober" }, { label: "Omzet", value: "€ 360,00" }];
  const money = wordsFor("hours.approve", {}, card({ title: "Uren goedkeuren", risk: "financial", lines }));
  assert.deepEqual(money.sure, {
    question: "Uren goedkeuren · Chef: Chef Een · Omzet: € 360,00. Dit kan niet ongedaan worden gemaakt. Weet je het zeker?",
    yes: "Ja, uren goedkeuren",
  });
  const plain = wordsFor("placements.cancel", {}, card({ title: "Plaatsing annuleren", risk: "financial", lines: lines.slice(0, 2), undo: { can: true } }));
  assert.equal(plain.sure!.question, "Plaatsing annuleren · Chef: Chef Een · Dienst: maandag 12 oktober. Weet je het zeker?");
  const to = (n: number) => Array.from({ length: n }, (_, i) => `Chef ${i} <${i}@test.invalid>`);
  assert.equal(wordsFor("email.send_to_client", {}, card({ recipients: to(5) })).sure, null);
  assert.match(wordsFor("email.send_to_client", {}, card({ recipients: to(6) })).sure!.question, /^Dit gaat naar 6 ontvangers/);
});

test("only actions of one kind without money or a message go together", () => {
  assert.equal(wordsFor("contacts.log", {}, card()).together, "contact vastleggen");
  assert.equal(wordsFor("contacts.log", {}, card({ recipients: ["Chef Een <een@test.invalid>"] })).together, null);
  assert.equal(wordsFor("shifts.create", {}, card({ lines: [{ label: "Tarief", value: "€ 45,00" }] })).together, null);
  assert.equal(wordsFor("placements.propose", {}, card()).together, null);
});

test("the text of a card can be changed only when it came from the assistant", () => {
  const input = { chefId: "1", subject: "Rooster", body: "Morgen." };
  const shown = card({ text: "Morgen." });
  assert.deepEqual(wordsFor("email.send_to_chef", input, shown).draft, { text: "Morgen.", subject: "Rooster" });
  assert.deepEqual(withDraft(input, shown, { text: "Vrijdag.", subject: "Nieuw" }), { chefId: "1", subject: "Nieuw", body: "Vrijdag." });
  // No subject on the card: it cannot be added either.
  assert.deepEqual(withDraft({ reason: "Morgen." }, shown, { text: "Vrijdag.", subject: "Nieuw" }), { reason: "Vrijdag." });
  assert.equal(wordsFor("memory.forget", { id: "1" }, shown).draft, null);
  assert.equal(withDraft({ id: "1" }, shown, { text: "Vrijdag." }), null);
  assert.equal(wordsFor("placements.confirm", input, card()).draft, null);
});

test("a card says whether it can be put back, and what to do when it cannot", () => {
  const after = (undo: ActionCard["undo"]) => wordsFor("hours.approve", {}, card({ undo })).after;
  assert.equal(after({ can: true }), "Je kunt dit 30 dagen ongedaan maken.");
  assert.equal(after({ can: false }), "Dit kan niet ongedaan worden gemaakt.");
  assert.equal(after({ can: false, instead: "corrigeer de uren" }), "Dit kan niet ongedaan worden gemaakt. Klopt het later toch niet: corrigeer de uren.");
});

test("only what somebody else gets to read waits a moment, and money does not", () => {
  const recipients = ["Chef Een <een@test.invalid>"];
  assert.equal(wordsFor("placements.propose", {}, card({ recipients })).later, true);
  assert.equal(wordsFor("placements.propose", {}, card()).later, false);
  assert.equal(wordsFor("placements.propose", {}, card({ recipients: ["Kopie: kantoor@test.invalid"] })).later, false);
  assert.equal(wordsFor("hours.approve", {}, card({ recipients, risk: "financial" })).later, false);
});

test("the buttons of a list count what is still ticked, with the total and who hears about it", () => {
  const items = [
    { label: "Uren van Chef Een", amountCents: 10_000, recipients: ["Chef Een <een@test.invalid>", "Hotel Noord <noord@test.invalid>"] },
    { label: "Uren van Chef Twee", amountCents: 25_050, recipients: ["Chef Twee <twee@test.invalid>", "Hotel Noord <noord@test.invalid>"] },
    { label: "Uren van Chef Drie", amountCents: 99_900, leftOut: "geen tarief" },
  ];
  const recipients = [...new Set(items.flatMap((item) => item.recipients ?? []))];
  const list = card({ title: "Uren goedkeuren", risk: "financial", items, recipients });
  const words = wordsFor("hours.approve", {}, list);
  assert.equal(words.together, null, "a list is never approved together with another card");

  const all = whenTicked({ card: list, ...words }, []);
  assert.deepEqual([all.yes, all.total, all.goes], ["Uren goedkeuren (2)", "€\u00a0350,50", [0, 1]]);
  assert.match(all.sure!.question, /^Uren goedkeuren · Aantal: 2 van 3 · Samen: €\u00a0350,50\. Dit kan niet ongedaan/);

  const one = whenTicked({ card: list, ...words }, [0]);
  assert.deepEqual([one.yes, one.total, one.goes], ["Uren goedkeuren (1)", "€\u00a0250,50", [1]]);
  assert.deepEqual(one.recipients, ["Hotel Noord <noord@test.invalid>", "Chef Twee <twee@test.invalid>"]);
  assert.match(one.sure!.question, /Aantal: 1 van 3 · Samen: €\u00a0250,50/);
});
