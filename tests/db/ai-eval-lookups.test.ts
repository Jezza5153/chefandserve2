/**
 * The questions for a real model come with made-up lookups. Those may not know more than the real
 * ones: an answer that is only good with a field the assistant never gets proves nothing.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { db } from "@/lib/db/client";
import { chefDocuments, payrollBatches } from "@/lib/db/schema";

import { ANSWER_CASES, WORLD, type StandIn } from "../../scripts/lib/ai-eval-cases";
import { useDatabase } from "../_support/db";
import { makeClient, makeHours, makeJob, makeShift } from "../_support/factories";
import { actor, ask } from "./_tools";

useDatabase();

/** "clients[].name: string" for everything in it. Rows are taken together, and empty is no kind. */
function fields(value: unknown, path = ""): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return [...new Set(value.flatMap((row) => fields(row, `${path}[]`)))];
  if (typeof value !== "object") return [`${path}: ${typeof value}`];
  return Object.entries(value).flatMap(([name, v]) => fields(v, path ? `${path}.${name}` : name));
}
const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

test("a made-up lookup has no field that the real one does not give", async () => {
  const job = { shift: { clientRateCents: 6000, chefRateCents: 4200, city: "Amsterdam" } };
  const { client, chef, shift, placement } = await makeJob(job);
  const ids = { clientId: client.id, chefId: chef.id };
  await makeHours({ ...ids, shiftId: shift.id, placementId: placement.id, status: "client_signed", chefNotes: "Lang doorgewerkt" });
  // The same hotel and chef with hours in every other state a case is about.
  for (const status of ["submitted", "client_rejected", "admin_approved"] as const) {
    const more = await makeJob(job);
    await makeHours({ ...ids, shiftId: more.shift.id, placementId: more.placement.id, status, submittedAt: new Date(), adminApprovedAt: new Date() });
  }
  await makeShift({ clientId: (await makeClient()).id, status: "completed", startsAt: new Date(Date.now() - 100 * 24 * 3600_000) });
  await db.insert(chefDocuments).values({ chefId: chef.id, type: "id_document", filename: "id.pdf", r2Key: "a", expiresAt: new Date("2031-05-01"), verifiedAt: new Date() });
  await db.insert(payrollBatches).values({ periodStart: new Date("2027-02-22"), periodEnd: new Date("2027-02-28"), exportedAt: new Date(), rowCount: 1 });

  const ctx = { owner: await actor(), chef: await actor({ kind: "chef", entityId: chef.id }), client: await actor({ kind: "client", entityId: client.id }) };
  const input: Record<string, object> = {
    "shifts.detail": { shiftId: shift.id },
    "shifts.margin": { shiftId: shift.id },
    "onze.dienst_detail": { shiftId: shift.id },
    "hours.detail": { hoursId: (await ask<{ rows: { hoursId: string }[] }>("hours.list_awaiting_approval", {}, ctx.owner)).data.rows[0]!.hoursId },
  };

  const lookups: { who: keyof typeof WORLD; tool: string; standIn: StandIn; from: string }[] = [
    ...Object.entries(WORLD).flatMap(([who, world]) =>
      Object.entries(world).map(([tool, standIn]) => ({ who: who as keyof typeof WORLD, tool, standIn, from: who })),
    ),
    ...ANSWER_CASES.flatMap((c) => Object.entries(c.tools ?? {}).map(([tool, standIn]) => ({ who: c.who, tool, standIn, from: c.id }))),
  ];
  /** A shift that the made-up lists name, to open it. */
  const shiftId = /"shiftId":"([^"]+)"/.exec(JSON.stringify(WORLD.client["onze.diensten"]))![1]!;
  const invented: string[] = [];
  for (const { who, tool, standIn, from } of lookups) {
    const made = typeof standIn === "function" ? standIn({ shiftId }) : standIn;
    if (made === "fails") {
      assert.notEqual(typeof standIn, "function", `${from}: ${tool} does not know a shift of the list`);
      continue;
    }
    assert.doesNotMatch(JSON.stringify(made.data), /\d{2}T\d{2}:\d{2}/, `${from}: ${tool} gives a time that is not Dutch`);
    const real = await ask(tool, input[tool] ?? {}, who === "planner" ? ctx.owner : ctx[who]);
    const known = fields(plain(real.data));
    invented.push(...fields(plain(made.data)).filter((field) => !known.includes(field)).map((field) => `${from}: ${tool} ${field}`));
  }
  assert.deepEqual(invented, []);
});
