/** Moving over from the old planning system: what comes in, what is left for a person, and who hears of it. */
import "./_every-switch-on";

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, businessSettings, chefInvoiceItems, chefInvoices, externalRefs, notificationPrefs, placements, shiftHours, shifts } from "@/lib/db/schema";
import { approveHoursBulk } from "@/lib/domain/hours";
import { adminEditHours } from "@/lib/domain/hours-admin";
import { importCommand } from "@/lib/domain/old-system-command";
import { importFromOldSystem } from "@/lib/domain/old-system-import";
import { undoImport } from "@/lib/domain/old-system-undo";
import { cancelShiftAndPlacements } from "@/lib/domain/shift-status";
import { updateShift } from "@/lib/domain/shifts";
import { withTx } from "@/lib/db/tx";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift, makeUser, signIn } from "../_support/factories";
import { mails, stubModule } from "../_support/preload";

useDatabase();
// The worker reads a local settings file when it starts.
stubModule("dotenv", { config: () => ({}) });

const FOLDER = "tests/fixtures/old-system";
const example = (name: string) => readFileSync(`${FOLDER}/${name}.csv`, "utf8");
const [SHIFTS, CHEFS, HOURS] = ["diensten", "chefs", "uren"].map(example);
/** After the hours in the example, before its shifts. */
const now = new Date("2026-12-20T12:00:00Z");

/** The people of the example files, with a login and everything set to "send me all". */
async function people() {
  const login = async (kind: "chef" | "client") => {
    const user = await makeUser({ kind, status: "active" });
    await db.insert(notificationPrefs).values({ userId: user.id, prefs: {} });
    return user.id;
  };
  return {
    hotel: await makeClient({ companyName: "Hotel De Blauwe Reiger", shiftAddress: "Kade 1", city: "Voorbeelddorp", userId: await login("client") }),
    cafe: await makeClient({ companyName: "Café Zonsteen", userId: await login("client") }),
    noor: await makeChef({ fullName: "Noor Testman", userId: await login("chef") }),
    emile: await makeChef({ fullName: "Émile  Proefstuk", userId: await login("chef") }),
    sam: await makeChef({ fullName: "Sam Voorbeeld", userId: await login("chef") }),
  };
}

const run = (input: Parameters<typeof importFromOldSystem>[0]) =>
  importFromOldSystem({ cutover: "2027-01-01", execute: true, now, ...input });
const outcomes = (report: Awaited<ReturnType<typeof run>>) => report.rows.map((r) => r.outcome);
const reason = (report: Awaited<ReturnType<typeof run>>) => report.rows.filter((r) => r.outcome === "skipped").map((r) => r.text).join("\n");

const shiftOf = async (number: string) => {
  const [row] = await db
    .select({ shift: shifts })
    .from(shifts)
    .innerJoin(externalRefs, and(eq(externalRefs.entityId, shifts.id), eq(externalRefs.entityType, "shift")))
    .where(eq(externalRefs.externalId, number));
  return row?.shift;
};
/** Every table with its rows as text, so "nothing changed" means nothing at all. */
async function everything(): Promise<Record<string, string>> {
  const { rows } = await db.execute<{ t: string }>(sql`select tablename as t from pg_tables where schemaname = 'public'`);
  const state: Record<string, string> = {};
  for (const { t } of rows) {
    const { rows: content } = await db.execute<{ all: string }>(
      sql`select coalesce(string_agg(to_jsonb(x)::text, '\n' order by to_jsonb(x)::text), '') as all from ${sql.identifier(t)} x`,
    );
    state[t] = content[0].all;
  }
  return state;
}
const differing = (a: Record<string, string>, b: Record<string, string>) => Object.keys(b).filter((t) => a[t] !== b[t]).sort();
const line = (header: string, ...rows: string[]) => [header.split("\n")[0], ...rows].join("\n");

test("without --execute nothing is saved, and every row says what would happen", async () => {
  await people();
  const before = await everything();
  const report = await run({ shifts: SHIFTS, chefs: CHEFS, hours: HOURS, execute: false });
  assert.equal(reason(report), "");
  assert.deepEqual(new Set(outcomes(report)), new Set(["new"]));
  assert.equal(report.rows.length, 10);
  assert.match(report.rows[0].text, /Hotel De Blauwe Reiger, ma 11 jan 2027 · 08:00–16:30, Sous-chef, aantal 2, klant 45,50, chef 28,00/);
  assert.deepEqual(differing(before, await everything()), []);
});

test("shifts, chefs and hours come in, and nobody hears of it", async () => {
  const { noor, cafe } = await people();
  await db.insert(businessSettings).values({ key: "hours_reminders", value: { enabled: true } });
  const before = await everything();
  const report = await run({ shifts: SHIFTS, chefs: CHEFS, hours: HOURS });
  assert.equal(reason(report), "");

  // Dutch time in the file, and a night shift that ends the next morning.
  const day = await shiftOf("5001");
  assert.deepEqual([day.startsAt.toISOString(), day.endsAt.toISOString()], ["2027-01-11T07:00:00.000Z", "2027-01-11T15:30:00.000Z"]);
  assert.deepEqual([day.headcount, day.clientRateCents, day.chefRateCents, day.location], [2, 4550, 2800, "Achteringang"]);
  assert.equal(day.status, "filled");
  const night = await shiftOf("5002");
  assert.equal(night.endsAt.toISOString(), "2027-01-12T05:00:00.000Z");
  assert.equal(night.location, "Kade 1");
  assert.equal((await shiftOf("5003")).clientId, cafe.id);
  const places = await db.select().from(placements).where(eq(placements.shiftId, day.id));
  assert.deepEqual(places.map((p) => p.status), ["confirmed", "confirmed"]);

  const touched = differing(before, await everything());
  assert.deepEqual(touched, ["audit_log", "external_refs", "placements", "shift_hours", "shifts"]);
  assert.deepEqual(mails, []);

  // Open hours wait for the client's signature. They are not approved, and not with one press either.
  const worked = await shiftOf("4901");
  assert.deepEqual([worked.status, worked.headcount], ["completed", 2]);
  const [mine] = await db.select().from(shiftHours).where(and(eq(shiftHours.shiftId, worked.id), eq(shiftHours.chefId, noor.id)));
  assert.deepEqual(
    [mine.status, mine.workedMinutes, mine.breakMinutes, mine.chefRateCents, mine.clientRateCents, mine.adminApprovedAt],
    ["submitted", 480, 30, 2800, 4550, null],
  );
  const owner = await signIn({ role: "owner" });
  const all = await db.select({ id: shiftHours.id }).from(shiftHours);
  await approveHoursBulk({ hoursIds: all.map((h) => h.id), approverUserId: owner.id });
  assert.equal((await db.select().from(shiftHours).where(eq(shiftHours.status, "admin_approved"))).length, 0);
});

test("the daily reminder about unsigned hours leaves imported hours alone", async (t) => {
  await people();
  await db.insert(businessSettings).values({ key: "hours_reminders", value: { enabled: true } });
  await run({ hours: HOURS });
  await db.update(shiftHours).set({ createdAt: new Date("2026-01-01"), updatedAt: new Date("2026-01-01") });
  const done = new Promise<number>((resolve) => t.mock.method(process, "exit", ((code: number) => resolve(code)) as never));
  createRequire(join(process.cwd(), "workers/_"))("./hours-reminders");
  assert.equal(await done, 0);
  assert.deepEqual(mails, []);
});

test("running the same files again changes nothing", async () => {
  await people();
  await run({ shifts: SHIFTS, chefs: CHEFS, hours: HOURS });
  const before = await everything();
  const again = await run({ shifts: SHIFTS, chefs: CHEFS, hours: HOURS });
  assert.deepEqual(new Set(outcomes(again)), new Set(["same"]));
  assert.deepEqual(differing(before, await everything()), []);
  // Weeks later those shifts are past. They are still known, so still no reason to complain.
  const later = await run({ shifts: SHIFTS, chefs: CHEFS, execute: false });
  assert.deepEqual(new Set(outcomes(later)), new Set(["same"]));
});

test("a changed row changes only what changed, and what the office did here stays", async () => {
  await people();
  await run({ shifts: SHIFTS, chefs: CHEFS, hours: HOURS });
  const old = await shiftOf("5001");
  await db.update(shifts).set({ chefRateCents: 3000, location: "Balie" }).where(eq(shifts.id, old.id));
  const before = await everything();

  const files = {
    shifts: SHIFTS.replace("08:00;16:30", "08:00;17:00"),
    chefs: CHEFS.replace("29,50", "30,00"),
    hours: HOURS.replace("16:30;30;45,50", "17:30;45;45,50"),
  };
  const report = await run(files);
  assert.deepEqual(outcomes(report), ["changed", "same", "same", "same", "changed", "same", "same", "changed", "same", "same"]);
  assert.match(report.rows[0].text, /^eind 11 jan, 16:30 → 11 jan, 17:00$/);
  assert.deepEqual(differing(before, await everything()), ["audit_log", "external_refs", "placements", "shift_hours", "shifts"]);
  assert.deepEqual(mails, []);
  const after = await shiftOf("5001");
  const expected = { ...old, endsAt: new Date("2027-01-11T16:00:00Z"), chefRateCents: 3000, location: "Balie" };
  assert.deepEqual(after, { ...expected, updatedAt: after.updatedAt });
  const [row] = await db.select().from(shiftHours).where(eq(shiftHours.breakMinutes, 45));
  assert.equal(row.workedMinutes, 9 * 60 + 30 - 45);

  // Both sides changed the same thing: a person decides, and the row stays as it is.
  const clash = await run({ shifts: files.shifts.replace("28,00", "29,00") });
  assert.match(reason(clash), /cheftarief is op beide plekken veranderd: hier 30,00, in het bestand 29,00/);
  assert.equal((await shiftOf("5001")).chefRateCents, 3000);
});

test("worked time follows the break the office corrected here", async () => {
  await people();
  await run({ hours: HOURS });
  const mine = eq(shiftHours.chefRateCents, 2800);
  const [row] = await db.select().from(shiftHours).where(mine);
  const owner = await signIn({ role: "owner" });
  await adminEditHours({ hoursId: row.id, actorUserId: owner.id, startedAt: row.startedAt, endedAt: row.endedAt, breakMinutes: 60, reason: "Pauze" });
  const report = await run({ hours: HOURS.replace("08:00;16:30;30", "08:00;17:30;30") });
  assert.match(report.rows[0].text, /^Noor Testman: eind 14 dec, 16:30 → 14 dec, 17:30$/);
  const [after] = await db.select().from(shiftHours).where(mine);
  assert.deepEqual([after.breakMinutes, after.workedMinutes], [60, 9 * 60 + 30 - 60]);
});

test("a chef only comes on a shift that itself came over right, for the rate in the file", async () => {
  const { noor, sam } = await people();
  await run({ shifts: SHIFTS });
  const shift = await shiftOf("5001");
  await makePlacement({ shiftId: shift.id, chefId: noor.id });
  const rate = await run({ chefs: line(CHEFS, "5001;901;Noor Testman;31") });
  assert.match(reason(rate), /Noor Testman is hier los van deze import bevestigd, met cheftarief 28,00. In het bestand staat 31,00/);
  assert.deepEqual(outcomes(await run({ chefs: line(CHEFS, "5001;901;Noor Testman;28") })), ["same"]);

  // Both sides moved this one: which time the chef agreed to is for a person.
  const night = await shiftOf("5002");
  await db.update(shifts).set({ startsAt: new Date("2027-01-11T20:00:00Z") }).where(eq(shifts.id, night.id));
  const moved = await run({ shifts: SHIFTS.replace("22:00;06:00", "23:00;06:00"), chefs: line(CHEFS, "5002;903;Sam Voorbeeld;") });
  assert.match(moved.rows.at(-1)!.text, /de dienst zelf is overgeslagen/);
  assert.deepEqual(await db.select().from(placements).where(eq(placements.chefId, sam.id)), []);
});

test("what the office does while the import runs counts too", async () => {
  const { sam, noor, cafe } = await people();
  await run({ shifts: SHIFTS, chefs: line(CHEFS, "5002;903;Sam Voorbeeld;") });
  const report = await run({
    shifts: SHIFTS.replace("22:00;06:00", "22:00;09:00"),
    chefs: line(CHEFS, "5003;901;Noor Testman;"),
    // By now the import has read what stands here.
    started: async () => {
      for (const chefId of [sam.id, noor.id]) {
        const elsewhere = await makeShift({ clientId: cafe.id, startsAt: new Date("2027-01-12T07:00:00Z") });
        await makePlacement({ shiftId: elsewhere.id, chefId });
      }
    },
  });
  assert.deepEqual(outcomes(report), ["same", "skipped", "same", "skipped"]);
  assert.match(report.rows[1].text, /^Sam Voorbeeld: staat al op een andere dienst: Café Zonsteen/);
  assert.match(report.rows[3].text, /^Noor Testman: staat al op een andere dienst: Café Zonsteen/);
  assert.equal((await shiftOf("5002")).endsAt.toISOString(), "2027-01-12T05:00:00.000Z");
});

test("a row that puts a chef in two places, or too many chefs on a shift, is skipped", async () => {
  const { noor, cafe } = await people();
  const busy = await makeShift({ clientId: cafe.id, startsAt: new Date("2027-01-12T06:30:00Z") });
  await makePlacement({ shiftId: busy.id, chefId: noor.id });
  const report = await run({
    shifts: SHIFTS.replace("Sous-chef;2;", "Sous-chef;1;"),
    chefs: CHEFS,
  });
  const text = reason(report);
  assert.match(text, /er zijn al 1 van de 1 gevraagde chefs: Noor Testman/);
  assert.match(text, /Noor Testman staat op die tijd al bij Café Zonsteen, di 12 jan 2027 · 07:30–15:30/);
  assert.equal((await db.select().from(placements)).length, 3);
});

test("a changed time or number of chefs is held against the chefs who are on it", async () => {
  await people();
  await run({ shifts: SHIFTS, chefs: CHEFS });
  const early = SHIFTS.replace("2027-01-11;22:00;06:00", "2027-01-11;22:00;08:00");
  const both = await run({ shifts: early.replace("Sous-chef;2;", "Sous-chef;1;"), chefs: CHEFS });
  assert.match(reason(await run({ shifts: SHIFTS.replace("2027-01-11;08:00", "2026-12-30;08:00") })), /verplaatst naar voor de overstap/);
  assert.match(reason(both), /er staan al 2 chefs op, het bestand vraagt er 1/);
  assert.equal(both.rows[1].outcome, "changed", "Sam has nothing else that morning");

  const clash = await run({ shifts: early.replace("12-1-2027;7:00;15:00", "11-1-2027;12:00;20:00") });
  assert.match(reason(clash), /Noor Testman staat op die tijd al bij Hotel De Blauwe Reiger/);
});

test("past shifts, a shift that already stands here and double rows are refused, the rest goes on", async () => {
  const { cafe } = await people();
  await makeShift({ clientId: cafe.id, startsAt: new Date("2027-01-12T06:00:00Z"), roleNeeded: "breakfast" });
  const report = await run({
    shifts: `${SHIFTS}5001;101;Hotel De Blauwe Reiger;2027-02-01;08:00;16:00;Commis;1;40;25;;
5004;101;Hotel De Blauwe Reiger;2026-12-19;08:00;16:00;Commis;1;40;25;;
5005;104;Nergens Bekend;2027-01-20;08:00;16:00;Commis;1;40;25;;
5006;101;Hotel De Blauwe Reiger;2027-01-20;acht;16:00;Commis;1;40;25;;
5007;101;Hotel De Blauwe Reiger;2027-01-20;08:00;16:00;Commis;1;40;25;;
5008;101;Hotel De Blauwe Reiger;2026-12-31;08:00;16:00;Commis;1;40;25;;
`,
    chefs: `${CHEFS}5005;901;Noor Testman;\n`,
  });
  assert.deepEqual(outcomes(report).slice(0, 9), ["new", "new", ...Array(5).fill("skipped"), "new", "skipped"]);
  const text = reason(report);
  assert.match(text, /al zo'n dienst op die tijd, zonder oud nummer/);
  assert.match(text, /dienst 5001 staat ook al op rij 2/);
  assert.match(text, /al begonnen of voorbij/);
  assert.match(text, /voor de overstap op 2027-01-01: die betaalt het oude systeem/);
  assert.match(text, /van "acht" is geen tijd/);
  assert.match(text, /deze dienst staat hier niet/);
  assert.deepEqual(report.unknown, ['klant "Nergens Bekend" (oud nummer 104): niet gevonden']);
  assert.ok(await shiftOf("5007"));
});

test("a name counts once: from then on the old number says who it is", async () => {
  const { cafe } = await people();
  const first = await run({ shifts: SHIFTS });
  assert.ok(first.byName.includes('klant "Zonsteen" (oud nummer 102) = Café Zonsteen'));
  await makeClient({ companyName: "Zonsteen Strand" });
  const second = await run({
    shifts: line(
      SHIFTS,
      "5010;102;Bistro Nieuwe Naam;2027-03-01;08:00;16:00;Commis;1;40;25;;",
      "5011;102;Zonsteen Strand;2027-03-02;08:00;16:00;Commis;1;40;25;;",
    ),
  });
  assert.deepEqual(second.byName, []);
  assert.equal((await shiftOf("5010")).clientId, cafe.id);
  assert.match(reason(second), /het oude nummer hoort bij Café Zonsteen, maar de naam past bij Zonsteen Strand/);
  assert.equal(await shiftOf("5011"), undefined);
});

test("hours the old system finished stay there, with a warning when they stand here too", async () => {
  await people();
  await run({ hours: HOURS });
  const paid = HOURS.replaceAll("nee;nee;nee", "ja;nee;ja");
  const report = await run({ hours: paid });
  assert.deepEqual(new Set(outcomes(report)), new Set(["skipped"]));
  assert.match(report.rows[0].text, /al goedgekeurd en betaald\. Van voor de overstap.*LET OP: hier staan ook uren/);
  const after = await run({ hours: paid, cutover: "2026-12-15" });
  assert.match(after.rows[2].text, /Van na de overstap: zoek uit welk systeem betaalt/);
  assert.match(after.rows[0].text, /Van voor de overstap/);

  const fresh = await run({ hours: line(HOURS, "4999;101;Hotel De Blauwe Reiger;Commis;901;Noor Testman;2026-12-01;08:00;16:00;0;40;25;nee;ja;nee") });
  assert.equal(outcomes(fresh)[0], "skipped");
  assert.equal(await shiftOf("4999"), undefined);
});

test("hours fill the concept this system made for a shift that came over earlier", async () => {
  const { noor, hotel } = await people();
  await run({ shifts: SHIFTS, chefs: CHEFS });
  const shift = await shiftOf("5001");
  const [place] = await db.select().from(placements).where(and(eq(placements.shiftId, shift.id), eq(placements.chefId, noor.id)));
  await db.update(placements).set({ status: "completed" }).where(eq(placements.id, place.id));
  await makeHours({
    placementId: place.id, shiftId: shift.id, chefId: noor.id, clientId: hotel.id, status: "draft",
    startedAt: shift.startsAt, endedAt: shift.endsAt, workedMinutes: 510,
  });
  const later = new Date("2027-01-20T12:00:00Z");
  const row = "5001;;;;901;Noor Testman;2027-01-11;08:15;16:45;30;;;nee;nee;nee";
  const report = await run({ hours: line(HOURS, row), now: later });
  assert.equal(outcomes(report)[0], "changed");
  const [hours] = await db.select().from(shiftHours);
  assert.deepEqual([hours.status, hours.workedMinutes, hours.startedAt.toISOString()], ["submitted", 480, "2027-01-11T07:15:00.000Z"]);
  assert.equal((await shiftOf("5001")).startsAt.toISOString(), shift.startsAt.toISOString(), "the plan stays the plan");

  // Signed here in the meantime: the old system has no say in it any more.
  await db.update(shiftHours).set({ status: "client_signed" });
  const late = await run({ hours: line(HOURS, row.replace("16:45", "18:00")), now: later });
  assert.match(reason(late), /al verder \("Door klant akkoord"\)/);
});

test("hours that cannot be right are skipped", async () => {
  const { sam, cafe } = await people();
  const elsewhere = await makeShift({ clientId: cafe.id, startsAt: new Date("2026-12-14T09:00:00Z"), status: "completed" });
  const place = await makePlacement({ shiftId: elsewhere.id, chefId: sam.id, status: "completed" });
  await makeHours({
    placementId: place.id, shiftId: elsewhere.id, chefId: sam.id, clientId: cafe.id, status: "submitted",
    startedAt: new Date("2026-12-14T09:00:00Z"),
  });
  const hotel = "101;Hotel De Blauwe Reiger;Commis";
  const report = await run({
    hours: line(
      HOURS,
      `4910;${hotel};903;Sam Voorbeeld;2026-12-14;12:00;20:00;0;40;25;nee;nee;nee`,
      `4911;${hotel};901;Noor Testman;2026-12-20;08:00;16:00;0;40;25;nee;nee;nee`,
      `4912;;;;901;Noor Testman;2026-12-16;08:00;16:00;0;40;25;nee;nee;nee`,
      `4913;${hotel};901;Noor Testman;2026-12-17;08:00;12:00;0;40;25;nee;nee;nee`,
      `4913;${hotel};901;Noor Testman;2026-12-17;16:00;20:00;0;40;25;nee;nee;nee`,
      `4913;${hotel};902;Emile Proefstuk;2026-12-19;08:00;12:00;0;40;25;nee;nee;nee`,
    ),
  });
  assert.deepEqual(outcomes(report), ["skipped", "skipped", "skipped", "new", "skipped", "skipped"]);
  const text = report.rows.map((r) => r.text);
  assert.match(text[0], /Sam Voorbeeld staat op die tijd al bij Café Zonsteen/);
  assert.match(text[1], /nog niet voorbij/);
  assert.match(text[2], /vul ook klant en functie in/);
  assert.match(text[4], /staat voor deze dienst ook al op rij 5/);
  assert.match(text[5], /op een ander moment/);
});

test("a shift cancelled here is not brought back", async () => {
  await people();
  await run({ shifts: SHIFTS, chefs: CHEFS });
  const shift = await shiftOf("5001");
  await withTx((tx) => cancelShiftAndPlacements(shift.id, "afgezegd", tx));
  const report = await run({ shifts: SHIFTS.replace("08:00;16:30", "08:00;17:00"), chefs: CHEFS });
  assert.match(reason(report), /hier geannuleerd, in het bestand veranderd/);
  assert.match(reason(report), /niet als bevestigd op de dienst \(geannuleerd\)/);
  assert.equal((await shiftOf("5001")).status, "cancelled");
});

test("a run is undone completely, as long as nobody worked on it", async () => {
  await people();
  const empty = await everything();
  const { run: name } = await run({ shifts: SHIFTS, chefs: CHEFS, hours: HOURS });
  const full = await everything();
  const trial = await undoImport({ run: name!, execute: false });
  assert.deepEqual(trial.removed, { uren: 3, "chef op dienst": 7, dienst: 5 });
  assert.deepEqual(differing(full, await everything()), []);
  await undoImport({ run: name!, execute: true });
  assert.deepEqual(differing(empty, await everything()), ["audit_log"]);
  assert.deepEqual(mails, []);
});

test("undoing leaves what somebody went on with, and names what it cannot put back", async () => {
  await people();
  const { run: first } = await run({ shifts: SHIFTS });
  const { run: second } = await run({ shifts: SHIFTS.replace("08:00;16:30", "08:00;17:00"), chefs: CHEFS, hours: HOURS });
  const signed = await shiftOf("4902");
  await db.update(shiftHours).set({ status: "client_signed" }).where(eq(shiftHours.shiftId, signed.id));
  const report = await undoImport({ run: second!, execute: true });
  assert.deepEqual(report.kept, [
    "uren 4902/903: hier intussen veranderd",
    "chef op dienst 4902/903: er hangt hier al iets aan",
    "dienst 4902: er hangt hier al iets aan",
  ]);
  assert.match(report.changed[0], /^dienst 5001: was eind 11 jan, 16:30$/);
  assert.ok(await shiftOf("4902"));
  assert.equal(await shiftOf("4901"), undefined);
  assert.equal((await shiftOf("5001")).status, "open");

  // A person typed something here that the import knows nothing about.
  const owner = await signIn({ role: "owner" });
  const night = await shiftOf("5002");
  const typed = await updateShift({
    shiftId: night.id,
    actorUserId: owner.id,
    seenAt: night.updatedAt,
    set: { dressCode: "Zwarte koksbuis" },
  });
  assert.equal(typed.ok, true);
  assert.deepEqual((await undoImport({ run: first!, execute: false })).kept, ["dienst 5002: hier intussen veranderd"]);
  await db.delete(auditLog).where(eq(auditLog.userId, owner.id));

  // The newest run first, then the one before it: that also takes out what the newest one changed.
  assert.deepEqual((await undoImport({ run: first!, execute: true })).kept, []);
  assert.deepEqual((await db.select({ id: shifts.id }).from(shifts)).map((s) => s.id), [signed.id]);
});

test("undoing leaves hours a chef already sent an invoice for", async () => {
  const { noor } = await people();
  const { run: name } = await run({ shifts: SHIFTS, chefs: CHEFS, hours: HOURS });
  const [worked] = await db.select().from(shiftHours).where(eq(shiftHours.chefId, noor.id));
  const [bill] = await db.insert(chefInvoices).values({ chefId: noor.id, amountCents: 100, status: "submitted" }).returning();
  await db.insert(chefInvoiceItems).values({ chefInvoiceId: bill!.id, shiftHoursId: worked!.id, amountCents: 100 });
  const report = await undoImport({ run: name!, execute: true });
  assert.equal(report.kept.length, 3);
  for (const line of report.kept) assert.match(line, /^(uren|chef op dienst|dienst) .*: er hangt hier al iets aan$/);
  assert.deepEqual((await db.select({ id: shiftHours.id }).from(shiftHours)).map((h) => h.id), [worked!.id]);
  assert.equal((await db.select().from(chefInvoiceItems)).length, 1);
});

test("undoing names the shift that grew with the hours of the run", async () => {
  await people();
  const [header, noor, emile] = HOURS.split("\n");
  await run({ hours: `${header}\n${noor}` });
  const { run: second } = await run({ hours: `${header}\n${noor}\n${emile}` });
  assert.equal((await shiftOf("4901")).headcount, 2);
  const report = await undoImport({ run: second!, execute: true });
  assert.deepEqual(report.removed, { uren: 1, "chef op dienst": 1 });
  assert.deepEqual(report.changed, ["dienst 4901: was begin 14 dec, 08:00, eind 14 dec, 16:30, aantal 1"]);
});

test("the command: a trial unless told otherwise, and an exit code that says whether a person is needed", async (t) => {
  await people();
  const folder = mkdtempSync(join(tmpdir(), "old-system-"));
  t.after(() => rmSync(folder, { recursive: true }));
  t.mock.timers.enable({ apis: ["Date"], now });
  const call = async (...args: string[]) => {
    const printed: string[] = [];
    return { code: await importCommand(args, (l) => printed.push(l)), text: printed.join("\n") };
  };
  const files = [`--shifts=${FOLDER}/diensten.csv`, `--chefs=${FOLDER}/chefs.csv`, "--cutover=2027-01-01"];

  const trial = await call(...files);
  assert.equal(trial.code, 0);
  assert.match(trial.text, /PROEF/);
  assert.equal((await db.select().from(shifts)).length, 0);

  const saved = await call(...files, `--hours=${FOLDER}/uren.csv`, "--execute");
  assert.equal(saved.code, 0);
  assert.match(saved.text, /^Import oud-\d+ loopt/, "known before the first row is saved");
  assert.match(saved.text, /diensten: 3 nieuw, 0 gewijzigd, 0 al goed, 0 OVERGESLAGEN/);
  const name = /--undo=(\S+)/.exec(saved.text)![1];

  const broken = join(folder, "diensten.csv");
  writeFileSync(broken, SHIFTS.replace("Zonsteen", "Nergens Bekend").replaceAll(";102;", ";;"));
  const skipped = await call(`--shifts=${broken}`, "--cutover=2027-01-01");
  assert.equal(skipped.code, 1);
  assert.match(skipped.text, /Voor een mens[\s\S]*Nergens Bekend/);

  const cutover = "--cutover=2027-01-01";
  for (const wrong of [[], [...files, "--exectue"], ["--shifts=nergens.csv", cutover], [files[0]], [`--chefs=${FOLDER}/diensten.csv`, cutover]]) {
    assert.equal((await call(...wrong)).code, 2, wrong.join(" "));
  }

  assert.match((await call(`--undo=${name}`)).text, /PROEF.*3 × uren/);
  assert.equal((await call(`--undo=${name}`, "--execute")).code, 0);
  assert.equal((await db.select().from(shifts)).length, 0);
  assert.equal((await call(`--undo=${name}`)).code, 1);
});
