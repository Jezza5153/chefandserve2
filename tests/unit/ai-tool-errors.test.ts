/** What a person and the model hear when a tool does not manage. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { executeTool } from "@/lib/ai/runtime/execute";
import type { AiAuditEvent } from "@/lib/ai/types";

async function failWith(err: unknown) {
  const log: AiAuditEvent[] = [];
  const result = await executeTool(
    {
      name: "chefs.find",
      title: "Chefs zoeken",
      description: "",
      risk: "read",
      permission: null,
      input: z.object({}),
      run: () => Promise.reject(err),
    },
    {},
    { channel: "dashboard", actor: { requestedByUserId: "u", requestedByRole: "owner", paServiceUserId: "u", effectivePerms: new Set() } },
    { auditSink: async (event) => void log.push(event), confirmSecret: "test" },
  );
  assert.equal(result.status, "error");
  return { said: (result as { error: string }).error, log: JSON.stringify(log) };
}

test("a reason in Dutch from the tool itself is passed on", async () => {
  assert.equal((await failWith(new Error("deze chef bestaat niet (meer)"))).said, '"Chefs zoeken" is niet gelukt: deze chef bestaat niet (meer)');
});

test("the words of a program go to the log and not to a person", async () => {
  const database = Object.assign(new Error('relation "chefs" does not exist'), { code: "42P01" });
  for (const err of [database, new TypeError("x is not a function"), new Error("wrong_status"), "stuk"]) {
    const { said, log } = await failWith(err);
    assert.equal(said, '"Chefs zoeken" is niet gelukt: er ging iets mis. Controleer eerst of er iets is veranderd.');
    assert.ok(log.includes(err instanceof Error ? JSON.stringify(err.message).slice(1, -1) : String(err)));
  }
});
