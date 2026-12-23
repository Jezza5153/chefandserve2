/** "Bekijk als" belongs to the person who started it, and ends when that person logs out. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";

import { ImpersonationBanner } from "@/components/admin/ImpersonationBanner";
import { db } from "@/lib/db/client";
import { aiMemoryProposals, auditLog } from "@/lib/db/schema";
import { createMemoryProposals } from "@/lib/domain/memory-proposals";

import { useDatabase } from "../_support/db";
import { makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, login, stubModule } from "../_support/preload";

useDatabase();

type Session = { user: { id: string; roles: string[] } };
stubModule("@/lib/auth", {
  auth: async () => login.session,
  signOut: async ({ redirectTo }: { redirectTo: string }) => {
    login.session = null;
    (await import("next/navigation")).redirect(redirectTo);
  },
});
/* eslint-disable @typescript-eslint/no-require-imports */
const { SignOutLink } = require("@/app/(admin)/_components/SignOutLink") as typeof import("@/app/(admin)/_components/SignOutLink");
const { POST: decide } = require("@/app/api/ai/memory-proposals/route") as typeof import("@/app/api/ai/memory-proposals/route");
const { POST: stop } = require("@/app/api/impersonate/stop/route") as typeof import("@/app/api/impersonate/stop/route");
const { recordAuditFromRequest } = require("@/lib/audit") as typeof import("@/lib/audit");
const { isImpersonating, startImpersonation, stopImpersonation } = require("@/lib/domain/impersonation") as typeof import("@/lib/domain/impersonation");
const { requireAuth } = require("@/lib/permissions") as typeof import("@/lib/permissions");
/* eslint-enable @typescript-eslint/no-require-imports */

/** An admin looks along as a chef. */
async function lookAlong() {
  const admin = await signIn({ role: "super_admin" });
  const chef = await makeUser({ kind: "chef", status: "active" });
  assert.deepEqual(await startImpersonation(chef.id, admin.id), { ok: true });
  return { admin, chef };
}
const logOut = () => redirectOf((SignOutLink({}).props as { action: () => Promise<void> }).action());
/** On whose name, and behind it whose, something is written down now. */
async function written() {
  await db.delete(auditLog);
  await recordAuditFromRequest({ action: "x", resource: "x", resourceId: "x", after: { a: 1 } });
  const [row] = await db.select().from(auditLog);
  return { behind: row!.impersonatorUserId, after: row!.after };
}

test("whoever started it looks along, and it is written down as such", async () => {
  const { admin, chef } = await lookAlong();
  assert.equal(await isImpersonating(), true);
  assert.equal((await requireAuth()).user.id, chef.id);
  const { behind, after } = await written();
  assert.equal(behind, admin.id);
  assert.deepEqual(Object.keys(after as object).sort(), ["_imp", "a"]);

  await stopImpersonation();
  assert.equal(await isImpersonating(), false);
  assert.equal((await requireAuth()).user.id, admin.id);
});

test("logging out ends it, and writes down that it ended", async () => {
  const { admin, chef } = await lookAlong();
  assert.equal(await logOut(), "/login");
  assert.deepEqual([...cookieJar.keys()], []);
  const [stop] = await db.select().from(auditLog).where(eq(auditLog.action, "impersonation.stop"));
  assert.deepEqual([stop!.userId, stop!.resourceId], [admin.id, chef.id]);
});

test("somebody else who logs out clears what was left, and that is not written down as a stop of the first", async () => {
  await lookAlong();
  await signIn({ role: "owner", grants: [] });
  assert.equal(await logOut(), "/login");
  assert.equal(cookieJar.size, 0);
  assert.equal(await db.$count(auditLog, eq(auditLog.action, "impersonation.stop")), 0);
});

test("after the login ran out, the same person looks along again and can stop", async () => {
  const { admin, chef } = await lookAlong();
  const own = login.session;
  login.session = null;
  assert.equal(await isImpersonating(), false);
  assert.deepEqual(await written(), { behind: null, after: { a: 1 } });

  login.session = own;
  assert.equal((await requireAuth()).user.impersonator?.id, admin.id);
  const request = new NextRequest("https://app.test.invalid/api/impersonate/stop", { method: "POST" });
  assert.equal((await stop(request)).status, 303);
  assert.equal(cookieJar.size, 0);
  assert.equal((await requireAuth()).user.impersonator, undefined);
  const [row] = await db.select().from(auditLog).where(eq(auditLog.action, "impersonation.stop"));
  assert.deepEqual([row!.userId, row!.resourceId], [admin.id, chef.id]);
});

test("the bar with the Stop button is there for whoever looks along, and for nobody else", async () => {
  const bar = async () => renderToStaticMarkup(ImpersonationBanner({ session: await requireAuth() }));
  const { chef } = await lookAlong();
  assert.match(await bar(), new RegExp(`${chef.name ?? chef.email}.*action="/api/impersonate/stop".*Stop`));
  await signIn({ role: "owner", grants: [] });
  assert.equal(await bar(), "");
});

test("somebody who does not look along just logs out", async () => {
  await signIn({ role: "owner" });
  assert.equal(await logOut(), "/login");
  assert.equal((await db.select().from(auditLog)).length, 0);
});

test("the next person on that browser is only the own person", async () => {
  await lookAlong();
  // The login ran out: nobody pressed the button to log out.
  const next = await signIn({ role: "owner", grants: [] });
  assert.equal(cookieJar.size, 3);
  assert.equal(await isImpersonating(), false);
  const { user } = await requireAuth();
  assert.deepEqual([user.id, "impersonator" in user], [next.id, false]);
  assert.deepEqual(await written(), { behind: null, after: { a: 1 } });
});

test("a proposal for the memory waits while somebody looks along", async (t) => {
  process.env.AI_MEMORY_MINING_ENABLED = "true";
  t.after(() => delete process.env.AI_MEMORY_MINING_ENABLED);
  const { admin } = await lookAlong();
  await createMemoryProposals({ userId: admin.id, facts: ["Hotel Noord belt op maandag"] });
  const [proposal] = await db.select().from(aiMemoryProposals);
  const status = async () => (await db.select().from(aiMemoryProposals))[0]!.status;
  const press = async (action: string) => {
    const body = JSON.stringify({ id: proposal!.id, action });
    const answer = await decide(new Request("https://app.test.invalid/api/ai/memory-proposals", { method: "POST", body }));
    return { status: answer.status, ...((await answer.json()) as { ok: boolean; error?: string }) };
  };
  for (const action of ["accept", "dismiss"]) {
    assert.deepEqual(await press(action), {
      status: 403,
      ok: false,
      error: "Je bekijkt het systeem als iemand anders. Stop daarmee om iets uit te voeren.",
    });
    assert.equal(await status(), "pending");
  }
  await stopImpersonation();
  assert.equal((login.session as Session).user.id, admin.id);
  assert.equal((await press("dismiss")).ok, true);
  assert.equal(await status(), "dismissed");
});
