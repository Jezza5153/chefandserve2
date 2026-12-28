/**
 * How often a busy page waits for the database. On the server every query is a request of its own, so
 * a page that asks ten things one after another waits ten times. Queries that do not need each other's
 * answer go out together, in one `Promise.all`.
 *
 * A page over its limit: look in the message for a round that could have gone along with the one before.
 * Here `cache()` does nothing, because there is no page view, so the rights are read twice.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactNode } from "react";

import ChefDetailPage from "@/app/(admin)/admin/business/chefs/[id]/page";
import ClientDetailPage from "@/app/(admin)/admin/business/clients/[id]/page";
import OfficeStartPage from "@/app/(admin)/admin/business/page";
import PlanBoardPage from "@/app/(admin)/admin/business/roster/planbord/page";
import ShiftPage from "@/app/(admin)/admin/business/shifts/[id]/page";
import PlanningPage from "@/app/(admin)/admin/planning/page";
import ChefStartPage from "@/app/(chef)/chef/page";
import ClientStartPage from "@/app/(client)/client/page";

import { measured, useDatabase } from "../_support/db";
import { makeChef, makeClient, makeJob, signIn } from "../_support/factories";
import { chefLogin, show } from "./_chef-portal";

useDatabase();

const HOUR = 3_600_000;
const soon = () => ({ startsAt: new Date(Date.now() + 20 * HOUR), endsAt: new Date(Date.now() + 28 * HOUR) });
const none = { searchParams: Promise.resolve({}) } as never;
const of = (id: string) => ({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }) as never;

async function waitsAtMost(limit: number, page: () => ReactNode | Promise<ReactNode>, path?: string) {
  const { value, rounds } = await measured(async () => show(await page(), path));
  assert.ok(value.length > 1000, "the page did not show");
  const list = rounds.map((tables, i) => `${i + 1}. ${tables.join(", ")}`).join("\n");
  assert.ok(rounds.length <= limit, `waits ${rounds.length} times, at most ${limit} is fine:\n${list}`);
}

test("a round is what goes out together", async () => {
  const chef = await makeChef();
  const { rounds } = await measured(async () => {
    await Promise.all([makeClient(), makeClient()]);
    await makeChef();
  });
  assert.deepEqual(rounds, [["clients", "clients"], ["chefs"]]);
  assert.ok(chef.id);
});

test("the start page of a chef", async () => {
  const { chef } = await chefLogin();
  await makeJob({ shift: soon(), placement: { chefId: chef.id, status: "confirmed" } });
  await waitsAtMost(4, () => ChefStartPage(none));
});

test("the start page of a client", async () => {
  const user = await signIn({ user: { kind: "client" } });
  const client = await makeClient({ userId: user.id });
  await makeJob({ shift: { ...soon(), clientId: client.id }, placement: { status: "confirmed" } });
  await waitsAtMost(3, () => ClientStartPage(), "/client");
});

type Job = Awaited<ReturnType<typeof makeJob>>;
const office: [string, number, (job: Job) => ReactNode | Promise<ReactNode>][] = [
  ["the start page of the office", 8, () => OfficeStartPage(none)],
  ["planning", 8, () => PlanningPage(none)],
  ["the plan board", 4, () => PlanBoardPage(none)],
  ["a shift, with the matching", 10, ({ shift }) => ShiftPage(of(shift.id))],
  ["a chef", 9, ({ chef }) => ChefDetailPage(of(chef.id))],
  ["a client", 8, ({ client }) => ClientDetailPage(of(client.id))],
];
for (const [name, limit, page] of office) {
  test(name, async () => {
    await signIn({ role: "owner" });
    const job = await makeJob({ shift: { ...soon(), headcount: 3 }, placement: { status: "proposed" } });
    for (let i = 0; i < 3; i++) await makeChef({ vakniveau: job.shift.roleNeeded });
    await waitsAtMost(limit, () => page(job));
  });
}
