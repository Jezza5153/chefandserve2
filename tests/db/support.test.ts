/** The test tools themselves: migrations run, the app's own code works on them, nothing leaves. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq, sql } from "drizzle-orm";
import { createElement } from "react";

import { db } from "@/lib/db/client";
import { clients, shifts } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { sendEmail } from "@/lib/email";
import { requirePermission } from "@/lib/permissions";

import { useDatabase } from "../_support/db";
import { makeClient, makeJob, makeUser, redirectOf, signIn } from "../_support/factories";
import { mails, mailService } from "../_support/preload";

useDatabase();

test("the app's database code runs against the migrated schema", async () => {
  const { shift, client } = await makeJob();
  const [read] = await db.select().from(shifts).where(eq(shifts.id, shift.id));
  assert.equal(read!.clientId, client.id);
  assert.ok(read!.startsAt instanceof Date);
});

test("every test starts empty", async () => {
  assert.equal((await db.select().from(shifts)).length, 0);
});

test("a broken rule in the database reaches the app as an error with its code", async () => {
  await makeUser({ email: "same@test.invalid" });
  await assert.rejects(makeUser({ email: "same@test.invalid" }), { code: "23505" });
});

test("a transaction that throws leaves nothing behind", async () => {
  await assert.rejects(
    withTx(async (tx) => {
      await tx.insert(clients).values({ companyName: "Weg" });
      throw new Error("stop");
    }),
    /stop/,
  );
  assert.equal((await db.select().from(clients)).length, 0);
});

test("rights come from the catalogue", async () => {
  await signIn({ role: "planner" });
  assert.ok(await requirePermission("shifts", "write"));
  assert.equal(await redirectOf(requirePermission("invoices", "read")), "/admin/planning");
});

test("mail is caught, and can be refused", async () => {
  const mail = { to: "a@test.invalid", subject: "Hoi", react: createElement("p", null, "Tekst") };
  assert.deepEqual(await sendEmail(mail), { ok: true, id: "mail-1" });
  assert.match(mails[0]!.html, /Tekst/);
  mailService.refuse = "limit";
  assert.deepEqual(await sendEmail(mail), { ok: false, error: "limit" });
});

test("a test cannot reach the outside world", async () => {
  await assert.rejects(fetch("https://example.com"), /tried to reach example.com/);
});

test("statements side by side each get their own answer", async () => {
  await Promise.all(Array.from({ length: 5 }, (_, i) => makeClient({ companyName: `Hotel ${i}` })));
  const names = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      i % 2
        ? db.select({ n: clients.companyName }).from(clients).where(eq(clients.companyName, `Hotel ${i % 5}`))
        : db.select({ n: sql<string>`${`plain ${i}`}::text` }).from(clients).limit(1),
    ),
  );
  assert.deepEqual(names.map((rows) => rows[0]!.n), names.map((_, i) => (i % 2 ? `Hotel ${i % 5}` : `plain ${i}`)));
});

test("a transaction keeps the floor, and using db inside it is refused", async () => {
  const seen: string[] = [];
  await Promise.all([
    withTx(async (tx) => {
      await tx.insert(clients).values({ companyName: "In de transactie" });
      seen.push("tx");
      await tx.select().from(clients);
      seen.push("tx");
    }),
    db.select().from(clients).then(() => seen.push("db")),
  ]);
  assert.deepEqual(seen, ["tx", "tx", "db"]);
  await assert.rejects(withTx(() => db.select().from(clients)), /inside withTx/);
});
