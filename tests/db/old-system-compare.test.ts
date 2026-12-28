/** Two systems side by side: a difference shows by name on the screen and as a number in the file. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { and, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { clients, externalRefs, placements, shiftHours, shifts } from "@/lib/db/schema";
import { compareCommand } from "@/lib/domain/old-system-command";
import { compareWithOldSystem, readOnly, sharedCounts } from "@/lib/domain/old-system-compare";
import { importFromOldSystem } from "@/lib/domain/old-system-import";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makePlacement, makeShift } from "../_support/factories";

useDatabase();

const FOLDER = "tests/fixtures/old-system";
const [SHIFTS, CHEFS, HOURS] = ["diensten", "chefs", "uren"].map((n) => readFileSync(`${FOLDER}/${n}.csv`, "utf8"));
const week = { shifts: SHIFTS, chefs: CHEFS, from: "2027-01-11", to: "2027-01-12" };

/** Everything of the example files stands here too. */
async function sideBySide() {
  await makeClient({ companyName: "Hotel De Blauwe Reiger" });
  const cafe = await makeClient({ companyName: "Café Zonsteen" });
  for (const fullName of ["Noor Testman", "Émile Proefstuk", "Sam Voorbeeld"]) await makeChef({ fullName });
  const now = new Date("2026-12-20T12:00:00Z");
  await importFromOldSystem({ shifts: SHIFTS, chefs: CHEFS, hours: HOURS, cutover: "2027-01-01", execute: true, now });
  return { cafe };
}
const shiftOf = async (number: string) => {
  const [row] = await db
    .select({ id: shifts.id })
    .from(shifts)
    .innerJoin(externalRefs, and(eq(externalRefs.entityId, shifts.id), eq(externalRefs.entityType, "shift")))
    .where(eq(externalRefs.externalId, number));
  return row.id;
};

test("the same on both sides is no difference, per day and in Dutch time", async () => {
  await sideBySide();
  const { days, equal } = await compareWithOldSystem(week);
  assert.equal(equal, true);
  // Two shifts on Monday: two chefs for 8.5 hours and one through the night for 8. One on Tuesday.
  assert.deepEqual(days.map((d) => [d.day, d.old]), [
    ["2027-01-11", { shifts: 2, places: 3, chefs: 3, minutes: 25 * 60 }],
    ["2027-01-12", { shifts: 1, places: 1, chefs: 1, minutes: 8 * 60 }],
  ]);
  assert.deepEqual(days.map((d) => d.here), days.map((d) => d.old));
});

test("every difference is named, also when the counts are the same", async () => {
  const { cafe } = await sideBySide();
  const other = await makeChef({ fullName: "Bo Invaller" });
  await db.update(placements).set({ chefId: other.id }).where(eq(placements.shiftId, await shiftOf("5002")));
  const swapped = await compareWithOldSystem(week);
  assert.equal(swapped.equal, false);
  assert.deepEqual(swapped.days[0].old, swapped.days[0].here);
  assert.deepEqual(swapped.days[0].differences.map((d) => d.split(": ").at(-1)), [
    "Sam Voorbeeld staat alleen in het oude systeem op de dienst",
    "Bo Invaller staat alleen hier op de dienst",
  ]);

  // Moved to another day here, cancelled here, and one that only stands here.
  await db
    .update(shifts)
    .set({ startsAt: new Date("2027-01-13T06:00:00Z"), endsAt: new Date("2027-01-13T14:00:00Z") })
    .where(eq(shifts.id, await shiftOf("5003")));
  await db.update(shifts).set({ status: "cancelled" }).where(eq(shifts.id, await shiftOf("5001")));
  await makeShift({ clientId: cafe.id, startsAt: new Date("2027-01-12T23:30:00Z") }); // Wednesday, on a Dutch clock
  const { days } = await compareWithOldSystem({ ...week, to: "2027-01-13" });
  assert.match(days[0].differences[0], /dienst 5001.*is hier geannuleerd/);
  assert.match(days[1].differences[0], /dienst 5003.*tijd oud di 12 jan 2027 · 07:00–15:00, hier wo 13 jan 2027 · 07:00–15:00/);
  assert.match(days[2].differences[0], /Café Zonsteen, wo 13 jan 2027 · 00:30–08:30: staat alleen hier/);
  assert.deepEqual(days.map((d) => d.here.shifts), [1, 0, 2]);
});

test("a shift nobody brought over, and a row that cannot be read, are differences too", async () => {
  await sideBySide();
  const missing = await compareWithOldSystem({
    ...week,
    shifts: `${SHIFTS}5009;102;Zonsteen;2027-01-12;17:00;23:00;Commis;1;;;;\n`,
    chefs: `${CHEFS}5009;;Wie Is Dit;\n`,
  });
  assert.deepEqual(missing.days[1].differences, ["dienst 5009, Zonsteen, di 12 jan 2027 · 17:00–23:00: staat hier niet"]);
  const unread = await compareWithOldSystem({ ...week, chefs: `${CHEFS}5099;901;Noor Testman;\n5003;901;Noor Testman;\n` });
  assert.equal(unread.equal, false);
  assert.deepEqual(unread.unreadable, [
    "chefs rij 7, dienst 5003: staat twee keer in het bestand",
    "chefs rij 6: dienst 5099 staat niet in het bestand met diensten",
  ]);
});

test("with an hours file the worked hours are compared, not the planned ones", async () => {
  await sideBySide();
  const worked = {
    shifts: `${SHIFTS}4901;101;Hotel De Blauwe Reiger;2026-12-14;08:00;17:00;Sous-chef;2;;;;\n`,
    chefs: CHEFS,
    hours: HOURS.split("\n").filter((l) => !l.startsWith("4902")).join("\n"),
    from: "2026-12-14",
    to: "2026-12-14",
  };
  assert.deepEqual((await compareWithOldSystem(worked)).days[0].differences, []);
  await db.update(shiftHours).set({ workedMinutes: 420 }).where(eq(shiftHours.breakMinutes, 30));
  const { days } = await compareWithOldSystem(worked);
  assert.match(days[0].differences[0], /Noor Testman oud 8,00 uur, hier 7,00 uur/);
  assert.deepEqual([days[0].old.minutes, days[0].here.minutes], [930, 840]);
});

test("the file to share holds counts and not one name", async () => {
  const { cafe } = await sideBySide();
  const extra = await makeShift({ clientId: cafe.id, startsAt: new Date("2027-01-12T17:00:00Z") });
  await makePlacement({ shiftId: extra.id, chefId: (await makeChef({ fullName: "Bo Invaller" })).id });
  const text = sharedCounts(await compareWithOldSystem(week));
  assert.deepEqual(text.replace("\uFEFF", "").trim().split("\r\n").slice(1), [
    "2027-01-11;2;2;3;3;3;3;25,00;25,00;0",
    "2027-01-12;1;2;1;2;1;2;8,00;16,00;1",
    "totaal;3;4;4;5;4;5;33,00;41,00;1",
    "rijen die niet te vergelijken waren;;;;;;;;;0",
  ]);
  assert.doesNotMatch(text, /Noor|Testman|Reiger|Zonsteen|Invaller|500\d/);
});

test("the database refuses a write while comparing", async () => {
  await sideBySide();
  await assert.rejects(readOnly((tx) => tx.insert(clients).values({ companyName: "Mag niet" })), /read-only transaction/);
  await assert.rejects(readOnly((tx) => tx.delete(shifts)), /read-only transaction/);
  assert.equal((await db.select().from(shifts)).length, 5);
});

test("the exit code says whether there was a difference", async (t) => {
  await sideBySide();
  const folder = mkdtempSync(join(tmpdir(), "old-system-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const out = join(folder, "aantallen.csv");
  const call = async (...args: string[]) => {
    const printed: string[] = [];
    return { code: await compareCommand(args, (l) => printed.push(l)), text: printed.join("\n") };
  };
  const files = [`--shifts=${FOLDER}/diensten.csv`, `--chefs=${FOLDER}/chefs.csv`];
  const equal = await call(...files, "--from=2027-01-11", "--to=2027-01-12");
  assert.equal(equal.code, 0);
  assert.match(equal.text, /2027-01-11: gelijk[\s\S]*Geen verschil/);
  assert.equal(existsSync(out), false);

  await db.delete(placements).where(eq(placements.shiftId, await shiftOf("5002")));
  const different = await call(...files, "--from=11-1-2027", `--out=${out}`);
  assert.equal(different.code, 1);
  assert.match(different.text, /VERSCHIL[\s\S]*Sam Voorbeeld staat alleen in het oude systeem/);
  assert.match(readFileSync(out, "utf8"), /2027-01-11;2;2;3;3;3;2;/);

  for (const wrong of [files, [...files, "--from=morgen"], [...files, "--from=2027-01-12", "--to=2027-01-11"], ["--from=2027-01-11"]]) {
    assert.equal((await call(...wrong)).code, 2);
  }
});
