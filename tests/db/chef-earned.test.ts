/** "Totaal verdiend": what the hours came to, with the surcharge and with what the office corrected. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { db } from "@/lib/db/client";
import { shiftHourCorrections, shiftHourSurcharges } from "@/lib/db/schema";
import { getChefIntelSnapshot, getChefPatterns } from "@/lib/domain/intel";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeHours, makePlacement, makeShift } from "../_support/factories";

useDatabase();
const flags = env as Record<string, unknown>;
afterEach(() => void delete flags.HOURS_CORRECTION_NOTICE_ENABLED);

test("the total, the last thirty days and the sum per client count surcharges and corrections", async () => {
  const chef = await makeChef();
  const [small, big] = [await makeClient({ companyName: "Hotel A" }), await makeClient({ companyName: "Hotel B" })];
  const worked = async (clientId: string, more: { adminApprovedAt?: Date; status?: "admin_approved" | "submitted" } = {}) => {
    const shift = await makeShift({ clientId });
    const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, status: "completed" });
    // Eight hours at 28 euro.
    return makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId, adminApprovedAt: new Date(), ...more });
  };
  await worked(small.id, { adminApprovedAt: new Date(Date.now() - 90 * 86_400_000) });
  await worked(small.id, { status: "submitted" });
  const night = await worked(big.id);
  await db.insert(shiftHourSurcharges).values({
    shiftHoursId: night.id, ruleCode: "nacht", label: "Nachttoeslag", minutes: 480, clientPctBps: 5000, chefPctBps: 5000,
    baseClientRateCents: 4500, baseChefRateCents: 2800, clientAmountCents: 18_000, chefAmountCents: 11_200,
  });
  const longer = await worked(big.id);
  await db.insert(shiftHourCorrections).values({
    originalShiftHoursId: longer.id, correctionType: "time_change", reason: "Langer gewerkt", status: "approved",
    newWorkedMinutes: 540, deltaWorkedMinutes: 60, deltaChefAmountCents: 2_800, deltaClientAmountCents: 4_500,
  });
  const sums = (p: Awaited<ReturnType<typeof getChefPatterns>>) => [p.totalEarnedCents, p.earned30dCents, p.clientEarnings];
  const DAY = 22_400;
  const withCorrection = [
    3 * DAY + 11_200 + 2_800,
    2 * DAY + 11_200 + 2_800,
    [{ name: "Hotel B", cents: 2 * DAY + 11_200 + 2_800, shifts: 2 }, { name: "Hotel A", cents: DAY, shifts: 1 }],
  ];
  assert.deepEqual(sums((await getChefIntelSnapshot(chef.id))!.patterns), withCorrection, "for the office");

  // The chef reads a correction from the day corrections are told, as on the pages about hours.
  assert.deepEqual(sums(await getChefPatterns(chef.id)), [
    3 * DAY + 11_200,
    2 * DAY + 11_200,
    [{ name: "Hotel B", cents: 2 * DAY + 11_200, shifts: 2 }, { name: "Hotel A", cents: DAY, shifts: 1 }],
  ]);
  flags.HOURS_CORRECTION_NOTICE_ENABLED = "true";
  assert.deepEqual(sums(await getChefPatterns(chef.id)), withCorrection);
});
