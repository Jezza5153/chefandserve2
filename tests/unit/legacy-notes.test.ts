/** The headline "voor je belt" from the notes of the old system. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { latestLegacyNoteLine } from "@/lib/legacy-notes";

const HEADER = "═══ Oud systeem (ShiftManager, overgezet 2026-07-27) ═══";
const headline = (...lines: string[]) => latestLegacyNoteLine([HEADER, ...lines].join("\n"));

test("the newest note, wherever it stands, with its own day", () => {
  assert.equal(
    headline("• 2019-02-11 (Bert (kantoor)): intake", "• 2025-10-22 (Anna): wil alleen hotels", "• 2023-05-03 (Anna): was ziek"),
    "22 okt 2025: wil alleen hotels",
  );
  assert.equal(
    headline("Voorwaarden oud systeem: betaaltermijn 30 dgn", "• 05/08/2022 | wil een vast team", "• 3 | 08/07/2025 | Evaluatie | tevreden over de brigade"),
    "8 jul 2025: tevreden over de brigade",
  );
});

test("a note without a day that can be right comes last, and gets no day", () => {
  assert.equal(headline("• 1900-01-01 (Anna): belt liever niet", "• 2023-05-03 (Anna): was ziek"), "3 mei 2023: was ziek");
  assert.equal(headline("• 1900-01-01 (Anna): belt liever niet"), "belt liever niet");
});

test("a long note is cut off, and one that goes on below is one line", () => {
  assert.equal(headline("• 2023-05-03 (Anna): eerste deel", "tweede deel", "• 2022-01-01 (Anna): x"), "3 mei 2023: eerste deel tweede deel");
  const line = headline(`• 2023-05-03 (Anna): ${"woord ".repeat(60)}`)!;
  assert.ok(line.length <= 160 && line.startsWith("3 mei 2023: woord") && line.endsWith("…"));
});

test("without notes it falls back to the hours of the old system, and then to nothing", () => {
  const stats = "Historie oud systeem: 155 uitnodigingen · ±1149 uur gewerkt";
  assert.equal(headline(stats), "±1149 uur gewerkt in het oude systeem (155 uitnodigingen).");
  assert.equal(headline("Tarieven (oud): zelfstandig werkend kok 40"), null);
  for (const none of [null, undefined, "", "Belt op 12-05-2023 terug"]) assert.equal(latestLegacyNoteLine(none), null);
});
