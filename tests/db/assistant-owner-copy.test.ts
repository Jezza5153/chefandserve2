/** Who else gets a mail of the assistant: the card names the same person as the mail itself. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { env } from "@/lib/env";

import { calls, says } from "../../scripts/lib/fake-claude";
import { useDatabase } from "../_support/db";
import { makeChef, makeClient, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { assistantOn, decide, send } from "./_assistant";

useDatabase();

const OWNER = "eigenaar@kantoor.test.invalid";
const mail = { subject: "Morgen", body: "Beste relatie,\n\nTot morgen." };

/** Ask for one mail, look at the card, and approve it. */
async function mailed(t: TestContext, role: "owner" | "super_admin", tool: string, input: object) {
  assistantOn(t, [calls(tool, { ...mail, ...input }), says("Goed.")]);
  await signIn({ role, user: { email: OWNER } });
  const [action] = (await send({ text: "Stuur een mail" })).actions!;
  await decide(action!.id, "approve");
  assert.equal(mails.length, 1);
  return { recipients: action!.card.recipients, sent: mails[0]! };
}

test("a mail to a client goes in copy to the owner's own account, and the card says so", async (t) => {
  assert.notEqual(env.MAARTEN_EMAIL, OWNER);
  const client = await makeClient({ companyName: "Hotel Noord", email: "planning@noord.test.invalid" });
  const { recipients, sent } = await mailed(t, "owner", "email__send_to_client", { clientId: client.id });
  assert.deepEqual(recipients, ["Hotel Noord <planning@noord.test.invalid>", `Kopie: ${OWNER}`]);
  assert.deepEqual([sent.cc, sent.reply_to].flat(), [OWNER, OWNER]);
});

test("a mail to a chef names the same person", async (t) => {
  const chef = await makeChef({ fullName: "Chef Een", email: "een@chef.test.invalid" });
  const { recipients, sent } = await mailed(t, "owner", "email__send_to_chef", { chefId: chef.id });
  assert.deepEqual(recipients, ["Chef Een <een@chef.test.invalid>", `Kopie: ${OWNER}`]);
  assert.deepEqual([sent.cc].flat(), [OWNER]);
});

test("a mail to the owner has no copy, on the card and in the mail", async (t) => {
  const asTyped = OWNER.replace("e", "E");
  const { recipients, sent } = await mailed(t, "owner", "email__send", { to: asTyped });
  assert.deepEqual(recipients, [asTyped]);
  assert.equal(sent.cc, undefined);
});

test("without an account of an owner both take the address of the settings", async (t) => {
  const { recipients, sent } = await mailed(t, "super_admin", "email__send", { to: "iemand@test.invalid" });
  assert.deepEqual(recipients, ["iemand@test.invalid", `Kopie: ${env.MAARTEN_EMAIL}`]);
  assert.deepEqual([sent.cc].flat(), [env.MAARTEN_EMAIL]);
});
