/** A client asks for other company data or another recurring shift; the office decides on the client page. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ChangeRequestsSection } from "@/app/(admin)/admin/business/clients/[id]/_components/ChangeRequestsSection";
import ClientDetailPage from "@/app/(admin)/admin/business/clients/[id]/page";
import { db } from "@/lib/db/client";
import { clientChangeRequests, clients, integrationOutbox, shiftTemplates, users } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeClient, makeUser, redirectOf, signIn } from "../_support/factories";
import { mails } from "../_support/preload";
import { show } from "./_chef-portal";

useDatabase();

type SectionProps = Parameters<typeof ChangeRequestsSection>[0];

const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

function findSection(node: ReactNode): ReactElement<SectionProps> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findSection(child);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
  if (node.type === ChangeRequestsSection) return node as unknown as ReactElement<SectionProps>;
  return findSection(node.props.children);
}

async function setup(field: string, values: { current?: unknown; proposed?: unknown } = {}) {
  await signIn({ role: "owner" });
  const user = await makeUser({ kind: "client", email: "oud@test.invalid" });
  const client = await makeClient({ userId: user.id, companyName: "Hotel Oud" });
  const [request] = await db
    .insert(clientChangeRequests)
    .values({
      clientId: client.id,
      field,
      currentValue: values.current ?? null,
      proposedValue: values.proposed ?? null,
      reason: "Graag een half uur later",
    })
    .returning();
  const page = async (query: Record<string, string> = {}) =>
    ClientDetailPage({
      params: Promise.resolve({ id: client.id }),
      searchParams: Promise.resolve(query),
    } as Parameters<typeof ClientDetailPage>[0]);
  const section = async () => findSection(await page())!;
  const decide = async (decision: "approve" | "reject", notes = "") => {
    const { approveClientChange, rejectClientChange } = (await section()).props;
    const form = new FormData();
    form.set("requestId", request!.id);
    form.set("decisionNotes", notes);
    return redirectOf((decision === "approve" ? approveClientChange : rejectClientChange)(form));
  };
  const readClient = async () => (await db.select().from(clients).where(eq(clients.id, client.id)))[0]!;
  return { client, user, page, section, decide, readClient };
}

async function setupPattern() {
  const other = await makeClient();
  const [pattern] = await db
    .insert(shiftTemplates)
    .values({
      clientId: other.id,
      dayOfWeek: 5,
      startsAtTime: "17:00",
      endsAtTime: "23:00",
      roleNeeded: "sous_chef",
    })
    .returning();
  const s = await setup(`template:${pattern!.id}`);
  await db.update(shiftTemplates).set({ clientId: s.client.id }).where(eq(shiftTemplates.id, pattern!.id));
  return { ...s, pattern: pattern! };
}

test("company data: approving applies it, tells the client the new value and passes it on", async () => {
  const s = await setup("companyName", { current: "Hotel Oud", proposed: "Hotel Nieuw" });
  await s.decide("approve");
  assert.equal((await s.readClient()).companyName, "Hotel Nieuw");
  assert.equal(mails[0]!.subject, "Wijziging doorgevoerd: Bedrijfsnaam");
  assert.match(words(mails[0]!.html), /Je wijziging is doorgevoerd .*Nieuwe waarde: Hotel Nieuw/);
  const [event] = await db.select().from(integrationOutbox);
  assert.deepEqual(event!.payloadJson, { field: "companyName", value: "Hotel Nieuw" });
});

test("a new payment term is applied", async () => {
  const s = await setup("paymentTermsDays", { current: 14, proposed: 30 });
  await s.decide("approve");
  assert.equal((await s.readClient()).paymentTermsDays, 30);
});

test("a new login address is applied to the login", async () => {
  const s = await setup("authEmail", { current: "oud@test.invalid", proposed: "nieuw@test.invalid" });
  await s.decide("approve");
  const [user] = await db.select().from(users).where(eq(users.id, s.user.id));
  assert.equal(user!.email, "nieuw@test.invalid");
  assert.equal(mails[0]!.subject, "Wijziging doorgevoerd: Inlog-e-mailadres");
});

test("a login address that is in use is refused, and the office reads why", async () => {
  await makeUser({ email: "bezet@test.invalid" });
  const s = await setup("authEmail", { current: "oud@test.invalid", proposed: "bezet@test.invalid" });
  const to = await s.decide("approve");
  assert.equal(mails.length, 0);
  assert.equal((await db.select().from(clientChangeRequests))[0]!.status, "pending");
  const query = Object.fromEntries(new URL(to, "https://x.test").searchParams);
  assert.match(words(await show(await s.page(query))), /al in gebruik/);
});

test("a recurring shift: approving is a promise, in words the client knows", async () => {
  const s = await setupPattern();
  const before = await db.select().from(shiftTemplates);
  const to = await s.decide("approve", "We starten volgende week");

  assert.deepEqual(await db.select().from(shiftTemplates), before);
  assert.equal((await db.select().from(integrationOutbox)).length, 0);

  const mail = `${mails[0]!.subject} ${words(mails[0]!.html)}`;
  assert.doesNotMatch(mail, /doorgevoerd|template|null|sous_chef/i);
  assert.ok(!mail.includes(s.pattern.id));
  assert.match(mail, /Akkoord, wij passen het aan/);
  assert.match(mail, /Elke vrijdag · 17:00 – 23:00/);
  assert.match(mail, /Tot die tijd blijft alles zoals het nu is/);
  assert.match(mail, /We starten volgende week/);

  const query = Object.fromEntries(new URL(to, "https://x.test").searchParams);
  const page = words(await show(await s.page(query)));
  assert.match(page, /Er is nog niets veranderd/);
  assert.doesNotMatch(page, /Doorgevoerd|template:/);
});

test("a recurring shift: the office reads before approving that nothing changes, and what to do", async () => {
  const s = await setupPattern();
  const html = renderToStaticMarkup(await s.section());
  const text = words(html);
  assert.match(text, /Vaste dienst: Elke vrijdag · 17:00 – 23:00 · Sous-chef/);
  assert.match(text, /Akkoord geven verandert niets aan de vaste dienst/);
  assert.match(text, /Pauzeer/);
  assert.doesNotMatch(text, /template:|Huidig:|Voorgesteld:/);
  assert.ok(html.includes(`href="/admin/business/templates/${s.pattern.id}"`));
});

test("a refused request changes nothing and does not promise anything", async () => {
  const s = await setup("companyName", { current: "Hotel Oud", proposed: "Hotel Nieuw" });
  await s.decide("reject");
  assert.equal((await s.readClient()).companyName, "Hotel Oud");
  assert.equal(mails[0]!.subject, "Wijzigingsverzoek niet doorgevoerd: Bedrijfsnaam");
  assert.equal((await db.select().from(integrationOutbox)).length, 0);
});

test("a request can be decided once", async () => {
  const s = await setup("companyName", { current: "Hotel Oud", proposed: "Hotel Nieuw" });
  const section = await s.section();
  await s.decide("reject");
  const form = new FormData();
  form.set("requestId", (await db.select().from(clientChangeRequests))[0]!.id);
  assert.match(await redirectOf(section.props.approveClientChange(form)), /err=request-gone/);
  assert.equal((await s.readClient()).companyName, "Hotel Oud");
  assert.equal(mails.length, 1);
});
