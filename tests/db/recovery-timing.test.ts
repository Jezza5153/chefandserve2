/** "Wachtwoord vergeten": the answer takes as long for an address with a login as for one without. */
import assert from "node:assert/strict";
import { test } from "node:test";

import * as nextServer from "next/server";

import { db } from "@/lib/db/client";
import { recoveryIntents } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeUser } from "../_support/factories";
import { mails, onFetch, stubModule } from "../_support/preload";

/** What still runs after the answer went to the browser. */
const later: (() => Promise<void>)[] = [];
stubModule("next/server", { ...nextServer, after: (task: () => Promise<void>) => void later.push(task) });

useDatabase();
const recover = async (email: string) => {
  const { requestRecovery } = await import("@/lib/domain/recovery");
  let asked = 0;
  const stop = onFetch(() => {
    asked++;
    return undefined;
  });
  later.length = 0;
  await requestRecovery({ email, intent: "password", origin: "https://app.test.invalid" });
  stop();
  return asked;
};
const login = { email: "lies@test.invalid", passwordHash: "x", totpEnabled: true } as const;

test("a known address costs no more work before the answer than an unknown one", async () => {
  await makeUser({ ...login, status: "active" });
  const unknown = await recover("niemand@test.invalid");
  assert.equal(later.length, 0);
  assert.equal(await recover(login.email), unknown);
  assert.equal(mails.length, 0);

  await later[0]!();
  assert.equal(mails.length, 1);
  const [intent] = await db.select().from(recoveryIntents);
  assert.ok(mails[0]!.html.includes(`https://app.test.invalid/recover/password?token=${intent!.token}`));
});

test("a mail that cannot be made does not become an error of its own", async (t) => {
  const user = await makeUser({ ...login, status: "active" });
  await recover(login.email);
  const said = t.mock.method(console, "error", () => {});
  t.after(onFetch((_url, init) => (String(init?.body).includes("recovery_intents") ? Promise.reject(new Error("weg")) : undefined)));
  await later[0]!();
  assert.equal(mails.length, 0);
  assert.ok(said.mock.callCount() > 0);
  assert.ok(!said.mock.calls.flatMap((c) => c.arguments).join(" ").includes(user.email));
});
