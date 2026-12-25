/** Who is logged in and whether the assistant is there: looked up once for a page, and again for the next. */
import { pageView } from "./_server-render";

import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { rolePermissions, users } from "@/lib/db/schema";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeUser, redirectOf, signIn } from "../_support/factories";
import { cookieJar, login, stubModule } from "../_support/preload";

useDatabase();

type Session = { user: { id: string } };
/** Whose request this is, when two run at the same time. */
const request = new AsyncLocalStorage<Session>();
// The real login check reads the version of somebody's rights from the database every time.
stubModule("@/lib/auth", {
  auth: async () => {
    const session = request.getStore() ?? (login.session as Session | null);
    if (session) await db.select({ v: users.permissionsVersion }).from(users).where(eq(users.id, session.user.id));
    return session;
  },
});
/* eslint-disable @typescript-eslint/no-require-imports */
const { requireAuth, requirePermission } = require("@/lib/permissions") as typeof import("@/lib/permissions");
const { aiReady, assistantReady } = require("@/lib/ai/read-model/assistant-ready") as typeof import("@/lib/ai/read-model/assistant-ready");
/* eslint-enable @typescript-eslint/no-require-imports */

/** The questions to the database while `run` works. */
async function questions(run: () => Promise<unknown>): Promise<string[]> {
  const asked: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    asked.push((JSON.parse(String(init?.body)) as { query: string }).query);
    return real(input, init);
  };
  try {
    await run();
  } finally {
    globalThis.fetch = real;
  }
  return asked;
}
const change = (t: TestContext, target: object, values: Record<string, string>) => {
  const before = { ...target };
  Object.assign(target, values);
  t.after(() => {
    for (const key of Object.keys(values)) delete (target as Record<string, unknown>)[key];
    Object.assign(target, before);
  });
};

test("a layout, a page and its parts ask for the login once", async () => {
  await signIn({ role: "owner" });
  let checks = 0;
  const check = async () => void (checks++, await requireAuth());
  const right = async () => void (checks++, await requirePermission("planning", "read"));
  const alone = await questions(() => pageView(check, right));
  const many = await questions(() => pageView(check, right, right, check, right, check));
  assert.equal(checks, 8);
  assert.deepEqual(many.toSorted(), alone.toSorted());
  assert.equal(new Set(many).size, many.length, "nothing is asked twice");
});

test("the next page view asks everything again and sees what changed in between", async () => {
  const user = await signIn({ role: "owner" });
  const page = () => pageView(async () => assert.equal((await requirePermission("cockpit", "read")).user.id, user.id));
  const first = await questions(page);
  assert.ok(first.length > 0);
  assert.deepEqual((await questions(page)).toSorted(), first.toSorted());

  await db.delete(rolePermissions);
  await pageView(async () => assert.equal(await redirectOf(requirePermission("cockpit", "read")), "/admin/business"));

  // Somebody else on the same server, right after, and then nobody.
  const other = await signIn();
  await pageView(async () => assert.equal((await requireAuth()).user.id, other.id));
  login.session = null;
  await pageView(async () => assert.equal(await redirectOf(requireAuth("/admin/planning")), "/login?next=%2Fadmin%2Fplanning"));
});

test("two people at the same moment each get their own page", async () => {
  const people = [await signIn(), await signIn()];
  const seen = await Promise.all(
    people.map(async ({ id }) => {
      const ids: string[] = [];
      const part = async () => void ids.push((await requireAuth()).user.id);
      await request.run({ user: { ...(login.session as Session).user, id } }, () => pageView(part, part, part));
      return ids;
    }),
  );
  assert.deepEqual(seen, people.map(({ id }) => [id, id, id]));
});

test("an action or an API route checks every time it is asked", async () => {
  await signIn({ role: "owner" });
  const once = await questions(() => requireAuth());
  const twice = await questions(async () => {
    await requireAuth();
    await requireAuth();
  });
  assert.ok(once.length > 0);
  assert.equal(twice.length, 2 * once.length);
});

test("looking along as somebody else is also looked up once, and ends at once", async () => {
  const admin = await signIn({ role: "super_admin" });
  const chef = await makeUser({ kind: "chef", status: "active" });
  cookieJar.set("cs_impersonate_target", chef.id);
  cookieJar.set("cs_impersonate_actor", admin.id);
  const see = (id: string) => async () => assert.equal((await requireAuth()).user.id, id);
  const alone = await questions(() => pageView(see(chef.id)));
  assert.deepEqual((await questions(() => pageView(see(chef.id), see(chef.id), see(chef.id)))).toSorted(), alone.toSorted());
  cookieJar.clear();
  await pageView(see(admin.id));
});

test("whether the assistant is there is looked up once per page view", async (t) => {
  change(t, env, { AI_ENABLED: "true", AI_AUDIENCE: "owner", OPENAI_API_KEY: "sk-test", OPENAI_MODEL: "gpt-5.4", AI_CONFIRM_SECRET: "x".repeat(32) });
  await signIn({ role: "owner" });
  const button = async () => assert.equal(await assistantReady(), true);
  const alone = await questions(() => pageView(button, () => aiReady()));
  assert.ok(alone.length > 1);
  const many = await questions(() => pageView(button, button, () => aiReady(), button, () => assistantReady(["owner"])));
  assert.deepEqual(many.toSorted(), alone.toSorted());

  // For the chat of another part of the site the answer is another one, also in the same page view.
  await pageView(button, async () => assert.equal(await assistantReady(["chef"]), false));

  // Switched off between two page views.
  (env as Record<string, unknown>).AI_ENABLED = "false";
  await pageView(async () => assert.equal(await assistantReady(), false));
});
