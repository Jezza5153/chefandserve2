/** What the copy of the old planning system can and cannot tell. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { db } from "@/lib/db/client";
import { legacyClientTotals, legacyOpsMonths } from "@/lib/db/schema";
import {
  getLegacyClientDemand,
  getLegacyForClient,
  getLegacyMonths,
  getLegacyRange,
  getLegacySameMonth,
  getLegacySummary,
} from "@/lib/domain/legacy-ops";
import { parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeClient } from "../_support/factories";

useDatabase();

/** Months in the archive, each with this many shifts and half of the places filled. */
async function copyMadeAt(createdAt: Date, months: Record<string, number>) {
  await db.insert(legacyOpsMonths).values(
    Object.entries(months).map(([month, orders]) => ({
      month: `${month}-01`,
      orders,
      slotsFilled: orders,
      slotsTotal: orders * 2,
      hoursFilled: orders * 8,
      createdAt,
    })),
  );
}

const august = parseDutchDateTime("2026-08-04", "12:00")!;

test("the month of the copy stays incomplete for good and is in no total or average", async () => {
  await copyMadeAt(august, { "2025-08": 300, "2026-06": 350, "2026-07": 380, "2026-08": 24, "2026-09": 2 });

  const months = await getLegacyMonths();
  assert.deepEqual(months.map((m) => [m.month, m.afgerond]), [
    ["2026-09", false],
    ["2026-08", false],
    ["2026-07", true],
    ["2026-06", true],
    ["2025-08", true],
  ]);
  assert.equal(months[1]!.opmerking, "niet volledig: de kopie is van 4 augustus 2026");
  assert.equal(months[2]!.opmerking, null);
  assert.deepEqual((await getLegacySameMonth(8)).map((m) => m.afgerond), [false, true]);

  const summary = (await getLegacySummary())!;
  assert.equal(summary.diensten, 300 + 350 + 380);
  assert.equal(summary.maanden, 3);
  assert.deepEqual([summary.van, summary.tot, summary.bijgewerkt], ["2025-08-01", "2026-07-01", "2026-08-04"]);
  assert.deepEqual(summary.onvolledig, ["2026-08", "2026-09"]);
  const range = await getLegacyRange("2026-07-01", "2026-12-31");
  assert.deepEqual([range.diensten, range.bijgewerkt], [380, "2026-08-04"]);
});

test("a copy made just after midnight on 1 January has all of December", async () => {
  await copyMadeAt(parseDutchDateTime("2026-01-01", "00:20")!, { "2025-12": 200, "2026-01": 10 });
  const summary = (await getLegacySummary())!;
  assert.deepEqual([summary.diensten, summary.bijgewerkt], [200, "2026-01-01"]);
});

test("a client who booked until the copy was made is not called gone", async () => {
  await copyMadeAt(august, { "2026-05": 300, "2026-06": 350, "2026-07": 380, "2026-08": 24 });
  const here = await makeClient({ companyName: "Klant met account" });
  await db.insert(legacyClientTotals).values([
    { clientName: "Boekte in juli", shifts: 90, firstMonth: "2024-01", lastMonth: "2026-07" },
    { clientName: "Stopte vorig jaar", shifts: 60, firstMonth: "2023-01", lastMonth: "2025-06" },
    { clientName: "Klant met account", clientId: here.id, shifts: 40, firstMonth: "2024-01", lastMonth: "2026-06" },
  ]);

  const { klanten, bijgewerkt } = await getLegacyClientDemand();
  assert.equal(bijgewerkt, "2026-08-04");
  assert.deepEqual(klanten.map((k) => k.status), ["nog_niet_overgezet", "weggevallen", "in_dit_systeem"]);

  const line = (await getLegacyForClient(here.id))!;
  assert.deepEqual([line.laatsteMaand, line.bijgewerkt, line.boekteNog], ["2026-06", "2026-08-04", true]);
});

test("an archive that stops long before it was copied loses nobody because of that", async () => {
  await copyMadeAt(august, { "2025-10": 300, "2025-11": 310, "2025-12": 150 });
  await db.insert(legacyClientTotals).values({ clientName: "Boekte tot het eind", shifts: 90, firstMonth: "2024-01", lastMonth: "2025-12" });
  assert.equal((await getLegacyClientDemand()).klanten[0]!.status, "nog_niet_overgezet");
  assert.equal((await getLegacySummary())!.diensten, 610);
});

test("an empty archive has no summary", async () => {
  assert.equal(await getLegacySummary(), null);
});
