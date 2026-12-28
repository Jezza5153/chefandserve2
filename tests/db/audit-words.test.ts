/** The office reads what happened in words, not as the key it is stored under. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { entityAuditTrail } from "@/lib/domain/audit-trail";
import { EVENT_LABELS } from "@/lib/notifications";

import { useDatabase } from "../_support/db";

useDatabase();

test("remembering something, and mailing a confirmation again, read as a sentence", async () => {
  for (const [action, words] of [
    ["facts.saved", "Vastgelegd om te onthouden"],
    ["facts.accepted", "Voorstel om te onthouden overgenomen"],
    ["facts.refused", "Voorstel om te onthouden afgewezen"],
    ["facts.withdrawn", "Hoeft niet meer onthouden te worden"],
    ["placements.client_confirmation_resent", "Bevestiging opnieuw naar de klant gestuurd"],
  ] as const) {
    await db.insert(auditLog).values({ action, resource: "test", resourceId: action });
    assert.deepEqual((await entityAuditTrail("test", action)).map((line) => line.label), [words]);
  }
});

test("who gets the messages about clients reads that unpaid invoices are among them", () => {
  assert.match(EVENT_LABELS.client_signal, /onbetaalde factuur/);
});
