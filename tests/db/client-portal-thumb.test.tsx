/** The client's portal on a phone: buttons as high as a thumb, rows that wrap, and one word for one thing. */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import * as React from "react";

import { ActionCard, ActionRow } from "@/components/dashboard/ActionCard";
import { clientShiftDetail } from "@/lib/ai/read-model/client-shift-detail";
import { activatePortalUser, inviteInternalStaff } from "@/lib/domain/portal-invites";
import { db } from "@/lib/db/client";
import { clientSubmissions, roles } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeClient, makeHours, makeJob, makeUser, signIn } from "../_support/factories";
import { mails, stubModule } from "../_support/preload";
import { show, words } from "./_chef-portal";

/** No browser here to click in: with this on, whatever opens on a click is open. */
let opened = false;
stubModule("react", {
  ...React,
  useState: (first: unknown) => {
    const [value, set] = React.useState(first);
    return [opened && value === false ? true : value, set];
  },
});
afterEach(() => void (opened = false));
useDatabase();

const parts = (html: string) =>
  [...html.matchAll(/<(button|select|textarea|summary|input|a)\b([^>]*)>/g)].filter(
    ([, tag, rest]) => !/type="(hidden|radio|checkbox)"/.test(rest!) && (tag !== "a" || /rounded-full|inline-flex/.test(rest!)),
  );
const send = () => {};

test("every button with which a client or chef says something back is as high as a thumb", async () => {
  const { RejectForm } = await import("@/app/(client)/client/shifts/[shiftId]/hours/RejectForm");
  const { ChangeRequestModal } = await import("@/app/(client)/client/shifts/[shiftId]/ChangeRequestModal");
  const { CancelRequestModal } = await import("@/app/(client)/client/shifts/[shiftId]/CancelRequestModal");
  const { ChefFeedbackForm } = await import("@/app/(client)/client/shifts/[shiftId]/ChefFeedbackForm");
  const { CancelShiftSection } = await import("@/app/(chef)/chef/shifts/[placementId]/CancelShiftSection");
  const { CopyUrlBlock } = await import("@/components/CopyUrlBlock");
  const screens = {
    reject: <RejectForm hoursId="1" shiftId="1" rejectAction={send} />,
    change: <ChangeRequestModal action={send} hasOpenRequest={false} />,
    cancel: <CancelRequestModal action={send} hasOpenRequest={false} />,
    remark: <ChefFeedbackForm placementId="1" action={send} />,
    "cancel by the chef": <CancelShiftSection placementId="1" tier="urgent" cancelAction={send} />,
    copy: <CopyUrlBlock url="https://app.test.invalid" />,
  };
  for (const [name, screen] of Object.entries(screens)) {
    for (opened of [false, true]) {
      const html = await show(screen, "/client/shifts/1");
      assert.ok(parts(html).length > 0, name);
      for (const [all] of parts(html)) assert.match(all, /class="[^"]*\bmin-h-11\b/, `${name}: ${all}`);
      for (const [label] of html.matchAll(/<label[^>]*>(?=<input type="(?:radio|checkbox)")/g)) assert.match(label, /min-h-11/, name);
    }
  }
});

test("a card on the first page wraps, and its button and rows are as high as a thumb", async () => {
  const html = await show(
    <ActionCard icon="✅" title="Rijksmonumentenrestauratieafdeling" count={2} ctaLabel="Bekijk" ctaHref="/client">
      <ActionRow label="Chef Een" href="/client/shifts/1" cta="Controleer →" />
    </ActionCard>,
  );
  const [row, title] = [...html.matchAll(/<div class="([^"]*)"/g)].map((m) => m[1]!).slice(1, 3);
  assert.match(row!, /flex-wrap/);
  assert.match(title!, /min-w-0/);
  for (const [link] of html.matchAll(/<a [^>]*>/g)) assert.match(link, /min-h-11/);
});

test("the list of requests shows the times, also when they are not known yet", async () => {
  const { default: Requests } = await import("@/app/(client)/client/requests/page");
  const user = await signIn({ user: { kind: "client" } });
  const client = await makeClient({ userId: user.id });
  const request = { source: "client_portal", clientId: client.id, companyName: client.companyName, dateNeeded: "2027-03-10" } as const;
  await db.insert(clientSubmissions).values([
    { ...request, externalId: "a", rawPayload: { startTime: "22:00", endTime: "06:00" } },
    { ...request, externalId: "b", rawPayload: { startTime: "17:00", endTime: null } },
    { ...request, externalId: "c", rawPayload: { segment: "hotel" } },
  ]);
  const page = async (query = {}) => show(await Requests({ searchParams: Promise.resolve(query) }), "/client/requests");
  const html = await page();
  const text = words(html);
  assert.match(text, /Tijden: 22:00 – 06:00 \(loopt door tot de volgende dag\)/);
  assert.match(text, /Tijden: vanaf 17:00, eindtijd nog niet bekend/);
  assert.equal(text.match(/Tijden:/g)!.length, 2);
  for (const [all] of parts(html)) assert.match(all, /class="[^"]*\bmin-h-11\b/, all);
  assert.match(await page({ ok: "cancelled" }), /role="status"[^>]*>✓ Aanvraag ingetrokken/);
  assert.match(await page({ err: "wrong_status" }), /role="alert"/);
});

test("the assistant tells a client about hours in the words of the client", async () => {
  const { client, chef, shift, placement } = await makeJob({ placement: { status: "completed" } });
  await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: client.id, status: "submitted" });
  const detail = await clientShiftDetail(client.id, shift.id);
  assert.match(JSON.stringify(detail), /"uren":"Wacht op je akkoord"/);
});

test("the subject of an invitation names the portal in one word", async () => {
  const actor = await makeUser();
  for (const kind of ["chef", "client"] as const) {
    await activatePortalUser((await makeUser({ kind, status: "invited" })).id, actor.id);
  }
  await db.insert(roles).values({ key: "planner", label: "Planner" });
  await inviteInternalStaff({ email: "c@test.invalid", name: "Collega", role: "planner", actingUserId: actor.id });
  assert.deepEqual(mails.map((m) => m.subject.split("— ")[1]), [
    "toegang tot je chefportaal",
    "toegang tot je klantportaal",
    "toegang tot het medewerkersportaal",
  ]);
});
