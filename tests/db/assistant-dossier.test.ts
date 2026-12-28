/** What the assistant tells about the notes of a chef or client, and how old it says they are. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { forModel } from "@/lib/ai/runtime/tool-result";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient } from "../_support/factories";
import { actor, ask, run, tools } from "./_tools";

useDatabase();

const HEADER = "═══ Oud systeem (ShiftManager, overgezet 2026-07-27) ═══";
type Dossier = { notes: string; noteCount: number; shownCount: number; undatedCount: number; truncated: boolean; newestNoteDate: string | null };
/** Asked by the owner. */
let ctx: Awaited<ReturnType<typeof actor>>;
beforeEach(async () => {
  ctx = await actor();
});
const aboutChef = async (...lines: string[]) =>
  ask<Dossier>("chefs.dossier", { chefId: (await makeChef({ fullName: "Kok Een", notes: lines.join("\n") })).id }, ctx);
const aboutClient = async (...lines: string[]) => {
  const { id } = await makeClient({ companyName: "Hotel Noord", notes: lines.join("\n") });
  return { id, ...(await ask<Dossier>("clients.dossier", { clientId: id }, ctx)) };
};
const starts = (notes: string) => notes.split("\n").map((line) => line.split(":")[0]);

test("a note of 2019 is told as one of 2019, not as one of the day it was copied", async () => {
  const { summary, data } = await aboutChef(HEADER, "• 2019-02-11 (Bert): wil geen nachten");
  assert.match(summary, /^Dossier van Kok Een: 1 notitie, van 11 februari 2019\./);
  assert.equal(data.newestNoteDate, "2019-02-11");
  assert.equal(data.notes, "• 11 februari 2019 (Bert): wil geen nachten");
});

test("the newest note comes first, and what has no day says so", async () => {
  const { summary, data } = await aboutChef(
    "Rijdt zelf.",
    "",
    HEADER,
    "Historie oud systeem: 155 uitnodigingen · ±1149 uur gewerkt",
    "• 2019-02-11 (Bert): intake",
    "• 2023-05-03 (Anna): wil alleen hotels",
    "Per volgend jaar geen weekenden",
  );
  assert.match(summary, /^Dossier van Kok Een: 4 notities, de nieuwste van 3 mei 2023, 2 zonder datum\. Ik laat ze allemaal zien\. Er staat ook een algemene notitie bij, zonder datum\./);
  assert.deepEqual(starts(data.notes), [
    "Algemene notitie, datum niet bekend",
    "• 3 mei 2023 (Anna)",
    "• 11 februari 2019 (Bert)",
    "• Datum niet bekend",
    "• Datum niet bekend, stond onder de notitie van 3 mei 2023 (Anna)",
  ]);
  assert.deepEqual([data.noteCount, data.shownCount, data.undatedCount, data.truncated], [4, 4, 2, false]);
});

test("a long history does not push out the briefing at the end, and the answer says how many notes it shows", async () => {
  const history = Array.from({ length: 40 }, (_, i) => `• ${i} | 01/${String((i % 12) + 1).padStart(2, "0")}/${2025 - Math.floor(i / 12)} | Evaluatie | ${"tevreden over de brigade ".repeat(12)}`);
  const briefing = `• Ingang via de zijdeur. ${"Neem je eigen messen mee. ".repeat(200)}`;
  const { id, summary, data } = await aboutClient(HEADER, "Blacklist (oud): Kok Twee — kwam niet opdagen", ...history, "", "Briefing (volledig, oud systeem):", briefing);
  assert.match(data.notes, /Briefing \(volledig, oud systeem\):\n• Ingang via de zijdeur\./);
  assert.match(data.notes, /Kok Twee — kwam niet opdagen/);
  assert.match(data.notes, /^• 1 december 2025: /);
  const shown = data.notes.split("\n").filter((line) => /^• (Datum|\d+ \w+ \d{4})/.test(line)).length;
  assert.equal(data.shownCount, shown);
  assert.ok(shown > 6 && shown < 42);
  assert.ok(summary.startsWith(`Dossier van Hotel Noord: 42 notities, de nieuwste van 1 december 2025, 2 zonder datum. Ik laat er ${shown} zien. Eén tekst is ingekort. Alles staat op de klantpagina.`), summary);

  // The model gets exactly this: nothing is cut again on the way.
  const result = await run("clients.dossier", { clientId: id }, ctx);
  const heard = forModel(tools.get("clients.dossier")!, result);
  assert.doesNotMatch(heard, /ONVOLLEDIG|getoond/);
  assert.ok(heard.includes(JSON.stringify(data.notes).slice(1, -1)));
});

test("many notes without a day and a long general note still leave room for the newest one", async () => {
  const { summary, data } = await aboutChef(
    "Belt graag. ".repeat(500),
    HEADER,
    ...Array.from({ length: 60 }, (_, i) => `• los ${i} ${"tekst ".repeat(60)}`),
    `• 2023-05-03 (Anna): ${"wil alleen hotels ".repeat(400)}`,
  );
  assert.match(data.notes, /\n• 3 mei 2023 \(Anna\): wil alleen hotels/);
  assert.match(summary, /61 notities, de nieuwste van 3 mei 2023, 60 zonder datum\. Ik laat er \d+ zien\./);
  assert.match(summary, /teksten zijn ingekort\. Alles staat op de chefpagina\./);
  assert.ok(data.notes.length <= 4500);
});

test("one long note, or a long general note, is only cut when there is no room for it", async () => {
  const text = "wil geen nachten. ".repeat(180).trim();
  const old = await aboutChef(HEADER, `• 2019-02-11 (Bert): ${text}`, "• 2018-02-11 (Bert): intake");
  assert.equal(old.data.notes, `• 11 februari 2019 (Bert): ${text}\n• 11 februari 2018 (Bert): intake`);
  assert.equal(old.data.truncated, false);
  const own = await aboutChef(text, "", HEADER, "• 2019-02-11 (Bert): intake");
  assert.equal(own.data.notes, `Algemene notitie, datum niet bekend: ${text}\n• 11 februari 2019 (Bert): intake`);
  assert.equal(own.data.truncated, false);
});

test("of a text without a single space the start is shown", async () => {
  const { summary, data } = await aboutChef(HEADER, `• 2019-02-11 (Bert): ${"a".repeat(20_000)}`);
  assert.match(data.notes, /^• 11 februari 2019 \(Bert\): a{1000,} … \(ingekort\)$/);
  assert.match(summary, /1 notitie, van 11 februari 2019\. Eén tekst is ingekort\. Alles staat op de chefpagina\./);
  assert.ok(data.notes.length <= 4500);
  // A smiley takes two places. Half of one is a sign that no supplier accepts.
  for (const start of ["", "a"]) {
    const smileys = await aboutChef(HEADER, `• 2019-02-11 (Bert): ${start}${"😀".repeat(5000)}`);
    assert.doesNotMatch(smileys.data.notes, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  }
});

test("a planner hears about the notes of a chef, and gets none of a client", async () => {
  const planner = { ...ctx, actor: { ...ctx.actor, requestedByRole: "planner", effectivePerms: new Set<string>(ROLE_GRANTS.planner) } };
  const chef = await makeChef({ notes: "• 2019-02-11 (Bert): wil geen nachten" });
  const client = await makeClient({ notes: "Blacklist (oud): Kok Twee — kwam niet opdagen" });
  assert.equal((await run("chefs.dossier", { chefId: chef.id }, planner)).status, "ok");
  // Whoever may not open the page of a chef does not get to hear what stands on it.
  const looksOnly = { ...planner, actor: { ...planner.actor, effectivePerms: new Set(["chefs.read"]) } };
  const without = await run("chefs.dossier", { chefId: chef.id }, looksOnly);
  assert.equal(without.status, "denied");
  assert.doesNotMatch(JSON.stringify(without), /geen nachten/);
  const refused = await run("clients.dossier", { clientId: client.id }, planner);
  assert.equal(refused.status, "denied");
  assert.doesNotMatch(JSON.stringify(refused), /Kok Twee/);
});

test("a phone number in an old note does not reach the model, also not when the note is cut right there", async () => {
  const { data } = await aboutChef(HEADER, `• 2023-05-03 (Anna): ${"x".repeat(1360)} 0612345678`, "• 2019-02-11 (Bert): bel 06 1234", "5678");
  assert.doesNotMatch(data.notes, /061|06 12|5678/);
});

test("only a general note, or nothing at all, is said as it is", async () => {
  const general = await aboutChef("Belt liever niet voor tien uur.");
  assert.match(general.summary, /^Dossier van Kok Een: een algemene notitie, zonder datum\./);
  assert.match(general.data.notes, /Belt liever niet voor tien uur\.$/);
  assert.match((await aboutChef("")).summary, /nog niets genoteerd/);
  assert.match((await aboutClient(" \n ")).summary, /nog niets genoteerd/);
  assert.match((await aboutClient("Tarieven (oud): kok 40")).summary, /1 notitie, zonder datum\..* Noem blacklist-redenen alleen als er naar gevraagd wordt\.$/);
});
