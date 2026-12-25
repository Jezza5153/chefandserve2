/** A task on somebody's own list, through the assistant. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseDutchDateTime } from "@/lib/dutch-time";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeUser } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { actor, ask, refusal } from "./_tools";

useDatabase();

test("a task is for today or later; a day that is over or does not exist is refused in words", async (t) => {
  // Ten past midnight in the Netherlands: in UTC it is still the 21st.
  t.mock.timers.enable({ apis: ["Date"], now: parseDutchDateTime("2026-12-22", "00:10")! });
  const ctx = await actor();
  const add = (dueAt?: string) => ["reminders.create", { body: "Offerte nakijken", dueAt }, ctx] as const;

  assert.match(await refusal(...add("2026-12-21")), /21 december 2026 is al voorbij, het is vandaag 22 december 2026/);
  assert.match(await refusal(...add("2025-12-24T09:00")), /24 december 2025 is al voorbij/);
  assert.match(await refusal(...add("2027-02-30")), /geen bestaande datum/);
  assert.match(await refusal(...add("morgen")), /"morgen" is geen bestaande datum/);

  for (const dueAt of ["2026-12-22", "2026-12-22T00:05", "2027-01-04T09:00", undefined, ""]) await ask(...add(dueAt));
  const { data } = await ask<{ reminders: { dueAt: string | null }[] }>("reminders.list", {}, ctx);
  assert.deepEqual(data.reminders.map((r) => r.dueAt), ["2026-12-22", "2026-12-22T00:05", "2027-01-04T09:00", null, null]);
});

test("who has a page with the list is sent there, and anybody else can ask for it here", async () => {
  const ctx = await actor();
  const added = async (rights: string[]) =>
    (await ask("reminders.create", { body: "Offerte nakijken" }, { ...ctx, actor: { ...ctx.actor, effectivePerms: new Set(rights) } })).summary;
  assert.match(await added([...ROLE_GRANTS.owner]), /Je ziet het op je beginpagina/);
  assert.match(await added([...ROLE_GRANTS.planner]), /Je ziet het op je beginpagina/);
  assert.match(await added(["assistant.use"]), /Vraag mij wat er op je lijstje staat/);
});

test("who looks along as somebody else does not get to read a list", async () => {
  const ctx = await actor();
  await ask("reminders.create", { body: "Verjaardag van Fien" }, ctx);
  cookieJar.set("cs_impersonate_target", (await makeUser()).id);
  cookieJar.set("cs_impersonate_actor", ctx.actor.requestedByUserId);
  const why = await refusal("reminders.list", {}, ctx);
  assert.match(why, /privé/);
  assert.doesNotMatch(why, /Fien/);
});
