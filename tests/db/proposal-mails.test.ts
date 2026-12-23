/** The mails that go out when the office proposes a chef. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { render } from "@react-email/render";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { placements } from "@/lib/db/schema";
import { proposePlacement } from "@/lib/domain/matching";
import { ShiftProposedEmail } from "@/emails/ShiftProposedEmail";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeShift, makeUser } from "../_support/factories";
import { mails } from "../_support/preload";
import { textOf } from "./_hours";

useDatabase();

test("the chef reads the note for the chef, and nobody outside reads the office note", async () => {
  const client = await makeClient();
  const chef = await makeChef();
  const shift = await makeShift({
    clientId: client.id,
    notes: "Lastige betaler, marge krap",
    chefVisibleNotes: "Neem eigen messen mee",
  });
  await proposePlacement(shift.id, chef.id, { proposedBy: (await makeUser()).id });
  assert.deepEqual(mails.map((m) => m.to[0]).sort(), [chef.email, client.email].sort());
  assert.match(mails.find((m) => m.to.includes(chef.email!))!.html, /Neem eigen messen mee/);
  for (const m of mails) assert.doesNotMatch(m.html, /Lastige betaler/);
});

test("the chef reads until when the offer stands", async () => {
  const chef = await makeChef();
  const startsAt = new Date(Date.now() + 5 * 24 * 3600_000);
  const shift = await makeShift({ clientId: (await makeClient()).id, startsAt });
  await proposePlacement(shift.id, chef.id, { proposedBy: (await makeUser()).id });
  const [offer] = await db.select().from(placements).where(eq(placements.chefId, chef.id));
  const day = offer!.expiresAt!.toLocaleDateString("nl-NL", {
    timeZone: "Europe/Amsterdam",
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  assert.match(mails.find((m) => m.to.includes(chef.email!))!.html, new RegExp(`annemen kan tot (<!-- -->)?${day}`));
});

test("without a note for the chef the mail has no note", async () => {
  const chef = await makeChef();
  const shift = await makeShift({ clientId: (await makeClient()).id, notes: "Alleen voor kantoor" });
  await proposePlacement(shift.id, chef.id, { proposedBy: (await makeUser()).id });
  assert.doesNotMatch(mails.find((m) => m.to.includes(chef.email!))!.html, /Notitie|Alleen voor kantoor/);
});

test("the rate in the mail is written as on the page, and a city that is not known leaves no hole", async () => {
  const mail = async (more: object) =>
    textOf(
      await render(
        ShiftProposedEmail({
          chefName: "Chef Een", clientName: "Hotel Een", shiftWhen: "maandag 1 maart, 10:00–18:00", shiftRole: "Sous-chef",
          placementUrl: "https://app.test.invalid/chef/shifts/1", ...more,
        }),
      ),
    ).replace(/<!-- ?-->/g, "");
  assert.match(await mail({ shiftRateEur: 31.5, shiftCity: "Utrecht" }), /18:00 ?in Utrecht ?\..*Tarief € 31,50 per uur/);
  const without = await mail({ shiftCity: null });
  assert.match(without, /maandag 1 maart, 10:00–18:00 ?\./);
  assert.doesNotMatch(without, /Tarief| in \./);
});
