/** What the assistant says about the copy of the old planning system. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { db } from "@/lib/db/client";
import { legacyClientTotals, legacyOpsMonths } from "@/lib/db/schema";
import { parseDutchDateTime } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeClient } from "../_support/factories";
import { actor, ask } from "./_tools";

useDatabase();

/** A copy of 4 August 2026: that month and the bookings for September are only part of a month. */
async function copy(months: Record<string, number>) {
  await db.insert(legacyOpsMonths).values(
    Object.entries(months).map(([month, orders]) => ({
      month: `${month}-01`,
      orders,
      slotsFilled: orders,
      slotsTotal: orders * 2,
      hoursFilled: orders * 8,
      createdAt: parseDutchDateTime("2026-08-04", "12:00")!,
    })),
  );
}
const MADE = /kopie van 4 augustus 2026/;

test("every view names the day of the copy", async () => {
  await copy({ "2025-08": 300, "2026-07": 380, "2026-08": 24 });
  const ctx = await actor();
  for (const view of ["samenvatting", "per_maand", "zelfde_maand", "per_klant"]) {
    const { data, summary } = await ask<{ bron: string }>("ops.history", { view, maand: 8 }, ctx);
    assert.match(summary, MADE, view);
    assert.match(data.bron, MADE, view);
  }
});

test("a month that was only partly copied is named as such, and never as one that still runs", async () => {
  await copy({ "2025-08": 300, "2026-07": 380, "2026-08": 24, "2026-09": 2 });
  const ctx = await actor();
  const months = (await ask("ops.history", { view: "per_maand" }, ctx)).summary;
  assert.match(months, /Laatste volledige maand is juli 2026: 380 diensten/);
  assert.match(months, /september 2026 en augustus 2026: niet volledig: de kopie is van 4 augustus 2026/);
  const august = (await ask("ops.history", { view: "zelfde_maand", maand: 8 }, ctx)).summary;
  assert.match(august, /gemiddeld 300 diensten per jaar over 1 volledige maand \(2025: 300\)/);
  assert.match(august, /2026 telt niet mee, niet volledig/);
  assert.doesNotMatch(months + august, /loopt nog|geboekt staat/);
  const all = (await ask("ops.history", {}, ctx)).summary;
  assert.match(all, /augustus 2025 t\/m juli 2026, alleen volledige maanden: 680 diensten/);
});

test("a list with only partly copied months has no full month to quote", async () => {
  await copy({ "2026-08": 24 });
  const ctx = await actor();
  assert.match((await ask("ops.history", { view: "per_maand", limit: 1 }, ctx)).summary, /Er zit geen volledige maand bij/);
  assert.match((await ask("ops.history", {}, ctx)).summary, /nog geen volledige maand/);
});

test("the copy never tells that a client has left", async () => {
  await copy({ "2026-05": 300, "2026-06": 350, "2026-07": 380, "2026-08": 24 });
  const here = await makeClient({ companyName: "Klant met account" });
  const stopped = await makeClient({ companyName: "Andere klant" });
  await db.insert(legacyClientTotals).values([
    { clientName: "Boekte in juli", shifts: 90, firstMonth: "2024-01", lastMonth: "2026-07" },
    { clientName: "Stopte vorig jaar", shifts: 60, firstMonth: "2023-01", lastMonth: "2025-06" },
    { clientName: "Klant met account", clientId: here.id, shifts: 40, firstMonth: "2024-01", lastMonth: "2026-07" },
    { clientName: "Andere klant", clientId: stopped.id, shifts: 30, firstMonth: "2023-01", lastMonth: "2025-06" },
  ]);
  const ctx = await actor();
  const { data, summary } = await ask<{ klanten: { klant: string; status: string }[] }>("ops.history", { view: "per_klant" }, ctx);
  assert.match(summary, /1 boekte toen al maanden niet.*Zeg dus van geen klant dat die weg is/);
  assert.equal(data.klanten[1]!.status, "boekte al maanden niet toen de kopie werd gemaakt");
  assert.doesNotMatch(JSON.stringify(data) + summary, /weggevallen|verlies|verloren|kwijt/);

  const line = async (clientId: string) => (await ask("clients.dossier", { clientId }, ctx)).summary;
  assert.match(await line(here.id), /kopie van 4 augustus 2026\) 40 diensten, vanaf januari 2024\. Ze boekten nog toen/);
  assert.match(await line(stopped.id), /30 diensten, van januari 2023 t\/m juni 2025\. Of ze na de kopie weer boekten/);
});
