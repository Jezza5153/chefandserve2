/** One mail to several people, of whom one has an address the mail service refuses. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { deliver } from "@/lib/mailer";

import { onFetch } from "../_support/preload";

test("everybody gets their own copy once, also when the same mail is offered again", async (t) => {
  /** What the service sent out, by the key it knows it by. */
  const sent = new Map<string, string>();
  t.after(
    onFetch((url, init) => {
      if (url !== "https://api.resend.com/emails") return undefined;
      const { to } = JSON.parse(String(init?.body)) as { to: string[] };
      const key = new Headers(init?.headers).get("Idempotency-Key")!;
      if (to.includes("kapot@test.invalid")) return Promise.resolve(Response.json({ message: "Invalid `to` field" }, { status: 422 }));
      // The same key is the same mail to the service: it sends nothing and gives the first answer.
      if (!sent.has(key)) sent.set(key, to.join());
      return Promise.resolve(Response.json({ id: `mail for ${sent.get(key)}` }));
    }),
  );
  const offer = (to: string[]) =>
    deliver({ to, subject: "Factuur", html: "<p>Factuur</p>", office: { email: "kantoor@test.invalid", phone: null }, idempotencyKey: "invoice-1" });

  const first = await offer(["een@test.invalid", "kapot@test.invalid", "twee@test.invalid"]);
  assert.ok(first.ok);
  assert.deepEqual(first.parts, [
    { address: "een@test.invalid", id: "mail for een@test.invalid" },
    { address: "twee@test.invalid", id: "mail for twee@test.invalid" },
  ]);
  assert.deepEqual(first.missed!.map((who) => who.address), ["kapot@test.invalid"]);

  await offer(["twee@test.invalid", "kapot@test.invalid", "een@test.invalid"]);
  assert.deepEqual([...sent.values()], ["een@test.invalid", "twee@test.invalid"]);
});
