/** The notes from the old system: each keeps its own day and writer, and not a word gets lost. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { splitOldDossier } from "@/lib/domain/old-dossier";

const TODAY = "2026-12-23";
const HEADER = "═══ Oud systeem (ShiftManager, overgezet 2026-07-27) ═══";
const split = (...lines: string[]) => splitOldDossier(lines.join("\n"), TODAY);
/** "day | writer | text", with where it stood when it has no day of its own. */
const inShort = (...lines: string[]) =>
  split(...lines).parts.map(
    ({ notedOn, author, body, below }) =>
      `${notedOn ?? "?"} | ${author ?? "?"} | ${body}${below ? ` [under ${below.notedOn ?? "?"} ${below.author ?? "?"}]` : ""}`,
  );

test("a note has its own day and writer, not the day of the copy", () => {
  assert.deepEqual(
    inShort(
      HEADER,
      "Historie oud systeem: 155 uitnodigingen · ±1149 uur gewerkt",
      "• 2023-05-03 (Anna): wil alleen hotels",
      "• 2019-02-11 (Bert (kantoor)): intake: rustig, werkt netjes",
    ),
    [
      "? | ? | Historie oud systeem: 155 uitnodigingen · ±1149 uur gewerkt",
      "2023-05-03 | Anna | wil alleen hotels",
      "2019-02-11 | Bert (kantoor) | intake: rustig, werkt netjes",
    ],
  );
});

test("the block of a client: agreements, blacklist with the reason, talks with a day, and the whole briefing", () => {
  assert.deepEqual(
    inShort(
      HEADER,
      "Voorwaarden oud systeem: betaaltermijn 30 dgn",
      "Tarieven (oud): zelfstandig werkend kok 40",
      "Blacklist (oud): Kok Een — kwam niet opdagen",
      "Blacklist (oud): Kok Twee — ruzie met de chef",
      "• 3 | 08/07/2026 | Evaluatie | tevreden over de brigade",
      "• 05/08/2022 | wil een vast team",
      "",
      "Briefing (volledig, oud systeem):",
      "• Info. Ingang via de zijdeur.",
      "• Eigen messen mee, sinds 12/05/2023.",
    ),
    [
      "? | ? | Voorwaarden oud systeem: betaaltermijn 30 dgn",
      "? | ? | Tarieven (oud): zelfstandig werkend kok 40",
      "? | ? | Blacklist (oud): Kok Een — kwam niet opdagen",
      "? | ? | Blacklist (oud): Kok Twee — ruzie met de chef",
      "2026-07-08 | ? | 3 | Evaluatie | tevreden over de brigade",
      "2022-08-05 | ? | wil een vast team",
      "? | ? | Briefing (volledig, oud systeem):\n• Info. Ingang via de zijdeur.\n• Eigen messen mee, sinds 12/05/2023.",
    ],
  );
});

test("a day that does not exist, lies ahead or stands for nothing is not known, and the text stays whole", () => {
  for (const day of ["2023-02-31", "0000-00-00", "1970-01-01", "2062-05-03", "31/02/2023", "2023-13-01"]) {
    assert.deepEqual(inShort(HEADER, `• ${day} (Anna): belt morgen`), [`? | Anna | ${day} (Anna): belt morgen`]);
  }
  // A day the text is about is not the day it was written.
  assert.deepEqual(inShort(HEADER, "• 24-12-2022 gesloten"), ["? | ? | 24-12-2022 gesloten"]);
});

test("a second line belongs to the note above it, but not under the last one: that is where people type", () => {
  assert.deepEqual(
    inShort(
      HEADER,
      "• 2023-05-03 (Anna): wil graag",
      "- alleen hotels",
      "- geen nachten",
      "• 2019-02-11 (Bert): intake",
      "Per volgend jaar geen weekenden meer",
      "",
      "Nieuw nummer gevraagd",
      "en gekregen",
    ),
    [
      "2023-05-03 | Anna | wil graag\n- alleen hotels\n- geen nachten",
      "2019-02-11 | Bert | intake",
      "? | ? | Per volgend jaar geen weekenden meer [under 2019-02-11 Bert]",
      "? | ? | Nieuw nummer gevraagd\nen gekregen [under 2019-02-11 Bert]",
    ],
  );
});

test("a day at the start of a next line is part of the note, reason or briefing it stands in", () => {
  assert.deepEqual(
    inShort(
      HEADER,
      "Blacklist (oud): Kok Een — twee keer:",
      "12/05/2023: kwam niet opdagen",
      "• 2023-05-03 (Anna): afgesproken:",
      "12-06-2023: proefdienst",
      "- 15-06-2023: belt terug",
      "• 2019-02-11 (Bert): intake",
    ),
    [
      "? | ? | Blacklist (oud): Kok Een — twee keer:\n12/05/2023: kwam niet opdagen",
      "2023-05-03 | Anna | afgesproken:\n12-06-2023: proefdienst\n- 15-06-2023: belt terug",
      "2019-02-11 | Bert | intake",
    ],
  );
  // Without the dot of the old system somebody typed it, and then each day is its own.
  assert.deepEqual(inShort(HEADER, "12-11-2026: gebeld", "5-10-2026: gemaild", "• 2019-02-11 (Bert): intake"), [
    "2026-11-12 | ? | gebeld",
    "2026-10-05 | ? | gemaild",
    "2019-02-11 | Bert | intake",
  ]);
});

test("what was typed below the last note is not put on that note, also when something with a day follows", () => {
  assert.deepEqual(inShort(HEADER, "• 2019-02-11 (Bert): intake", "Geen weekenden meer", "12-11-2026: gebeld", "wil meer uren"), [
    "2019-02-11 | Bert | intake",
    "? | ? | Geen weekenden meer [under 2019-02-11 Bert]",
    "2026-11-12 | ? | gebeld",
    "? | ? | wil meer uren [under 2026-11-12 ?]",
  ]);
  // Right below the last line of the copy, a line with a day is a note of that day.
  assert.deepEqual(inShort(HEADER, "• 2019-02-11 (Bert): intake", "12-11-2026: gebeld"), ["2019-02-11 | Bert | intake", "2026-11-12 | ? | gebeld"]);
  assert.deepEqual(inShort(HEADER, "Tarieven (oud): kok 40", "12-11-2026: nu 45"), ["? | ? | Tarieven (oud): kok 40", "2026-11-12 | ? | nu 45"]);
});

test("the writer is what stands between the brackets, however long, and no text with brackets of its own", () => {
  const long = "Anna en Bert van de planning, na overleg met de chef van de avond en die van het ontbijt";
  assert.deepEqual(inShort(HEADER, `• 2023-05-03 (${long}): mag terugkomen`, "• 2023-05-02 (Anna) gebeld over het tarief (40 euro): akkoord"), [
    `2023-05-03 | ${long} | mag terugkomen`,
    `? | ? | 2023-05-02 (Anna) gebeld over het tarief (40 euro): akkoord [under 2023-05-03 ${long}]`,
  ]);
});

test("a dot with nothing behind it is no note", () => {
  assert.deepEqual(inShort(HEADER, "•", "• 2019-02-11 (Bert): intake", "• "), ["2019-02-11 | Bert | intake"]);
});

test("text after a white line or behind a loose dot is never put on the name of the note above it", () => {
  assert.deepEqual(
    inShort(HEADER, "• 2023-05-03 (Anna): belt terug", "", "Komt met de trein", "• spreekt Pools", "• 12-11-2026: alles nog eens besproken", "• 2019-02-11 (Bert): intake"),
    [
      "2023-05-03 | Anna | belt terug",
      "? | ? | Komt met de trein [under 2023-05-03 Anna]",
      "? | ? | spreekt Pools [under 2023-05-03 Anna]",
      "2026-11-12 | ? | alles nog eens besproken",
      "2019-02-11 | Bert | intake",
    ],
  );
});

test("what the office wrote above the block stays theirs, word for word", () => {
  const own = "Bron: via via · Heeft autorijbewijs\n\n12-11-2026: gebeld, wil meer werken\nBlacklist (oud): zo noemden we dat";
  const { own: kept, parts } = split(own, "", HEADER, "• 2019-02-11 (Bert): intake");
  assert.equal(kept, own);
  assert.equal(parts.length, 1);
  // No block at all, and a block of which somebody took the header away.
  assert.deepEqual(split("Belt liever niet voor tien uur.\nZie 2019-02-11."), { own: "Belt liever niet voor tien uur.\nZie 2019-02-11.", parts: [] });
  const without = split("Rijdt zelf.", "• 2019-02-11 (Bert): intake");
  assert.deepEqual([without.own, without.parts.map((p) => p.notedOn)], ["Rijdt zelf.", ["2019-02-11"]]);
  assert.deepEqual(split(""), { own: "", parts: [] });
  // The same for a client, who has the whole briefing below it.
  const client = split("Betaalt op tijd.", "", "Tarieven (oud): kok 40", "• 3 | 08/07/2022 | Evaluatie | tevreden", "", "Briefing (volledig, oud systeem):", "• Via de zijdeur.");
  assert.deepEqual([client.own, client.parts.map((p) => p.notedOn)], ["Betaalt op tijd.", [null, "2022-07-08", null]]);
});

test("not a word gets lost, whatever the text looks like", () => {
  const texts = [
    ["Vooraf", HEADER, "Los onder de kop", "Historie oud systeem: 1 uitnodigingen", "erachter", "• 2023-05-03 (Anna):", "op de regel eronder", "", "", "los", "•", "• ", "• 2019-02-11 (Bert): x", "y", "", "z"],
    ["Briefing (volledig, oud systeem):", "", "zonder punten", HEADER, HEADER, "• 9 | 01/02/2023 | a | b | c", "tweede", "Vestigingen (oud): d — e 1, 1000 AA f"],
    ["• 31-02-2023 (Anna): g", "h", "• 2023-05-03 (): i", "• 2023-05-03: j", "1-2-2023 | k", "2023-05-03 (Anna) l", "Favorieten (oud): m, n", "o"],
  ];
  const words = (text: string) => text.split(/[\s•:|()]+/).filter(Boolean).sort();
  for (const newline of ["\n", "\r\n"]) {
    for (const lines of texts) {
      const { own, parts } = splitOldDossier(lines.join(newline), TODAY);
      // A day and a name leave the first line, or that line is still whole.
      const moved = (from: string | null, body: string) => (from && !body.split("\n")[0]!.includes(from) ? [from] : []);
      const days = parts.flatMap(({ notedOn, body }) => moved(notedOn, body));
      const names = parts.flatMap(({ author, body }) => moved(author, body));
      const kept = words([own, ...parts.map((p) => p.body), ...days, ...names].join("\n"));
      const given = words(lines.filter((line) => line !== HEADER).join("\n").replace("01/02/2023", "2023-02-01"));
      assert.deepEqual(kept, given);
    }
  }
});

test("the key of a note stays the same when something is added, and two equal notes have two", () => {
  const notes = ["• 2023-05-03 (Anna): belt terug", "• 2023-05-03 (Anna): belt terug", "• 2019-02-11 (Bert): intake"];
  const keys = split(HEADER, ...notes).parts.map((p) => p.sourceKey);
  assert.equal(new Set(keys).size, 3);
  const under = split("Nieuw bovenaan", HEADER, "• 2026-11-12 (Cor): nieuw", ...notes, "En onderaan").parts;
  assert.deepEqual(under.slice(1, 4).map((p) => p.sourceKey), keys);
  // One more note below, and that last line now stands between two notes.
  const between = split(HEADER, ...notes, "En onderaan", "• 2026-11-13 (Cor): nog een").parts;
  assert.equal(between[2]!.body, "intake\nEn onderaan");
  assert.deepEqual(between.slice(0, 3).map((p) => p.sourceKey), keys);
});
