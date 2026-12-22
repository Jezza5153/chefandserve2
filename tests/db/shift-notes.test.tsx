/** A note for the office stays in the office; a note for the chef reaches the chef. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import NewShiftPage from "@/app/(admin)/admin/business/shifts/new/page";
import { NotesForm } from "@/app/(admin)/admin/business/shifts/[id]/_components/NotesForm";
import { shiftsCreate } from "@/lib/ai/tools/shift-create";
import { db } from "@/lib/db/client";
import { shifts } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeClient, makeShift, redirectOf, signIn } from "../_support/factories";

useDatabase();

/** The text next to the field with this name. */
function labelOf(html: string, field: string): string {
  const label = html.match(/<label[\s\S]*?<\/label>/g)!.find((l) => l.includes(`name="${field}"`));
  assert.ok(label, `no field ${field}`);
  return label.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
}

function formAction(node: unknown): ((form: FormData) => Promise<void>) | undefined {
  if (Array.isArray(node)) return node.map(formAction).find(Boolean);
  const el = node as ReactElement<{ action?: (form: FormData) => Promise<void>; children?: unknown }> | null;
  if (!el?.props) return undefined;
  return el.type === "form" ? el.props.action : formAction(el.props.children);
}

test("the new-shift form says who reads which note, and saves each in its own place", async () => {
  await signIn({ role: "owner" });
  const client = await makeClient();
  const page = await NewShiftPage({ searchParams: Promise.resolve({}) });
  const html = renderToStaticMarkup(page);
  assert.match(labelOf(html, "notes"), /Notitie voor kantoor .*de chef en de klant niet/);
  assert.match(labelOf(html, "chefVisibleNotes"), /Notitie voor de chef .*De chef leest dit/);

  const form = new FormData();
  for (const [k, v] of Object.entries({
    clientId: client.id,
    startsAt: "2027-03-01T10:00",
    endsAt: "2027-03-01T18:00",
    roleNeeded: "sous_chef",
    headcount: "1",
    notes: "Marge bespreken",
    chefVisibleNotes: "Ingang aan de achterkant",
  }))
    form.set(k, v);
  await redirectOf(formAction(page)!(form));
  const [shift] = await db.select().from(shifts);
  assert.equal(shift!.notes, "Marge bespreken");
  assert.equal(shift!.chefVisibleNotes, "Ingang aan de achterkant");
});

test("the shift page uses the same names for the same notes", async () => {
  const shift = await makeShift({ clientId: (await makeClient()).id });
  const html = renderToStaticMarkup(<NotesForm updateShiftNotes={async () => {}} shift={shift} />);
  assert.match(labelOf(html, "notes"), /Notitie voor kantoor/);
  assert.match(labelOf(html, "chefVisibleNotes"), /Notitie voor de chef/);
  assert.match(labelOf(html, "clientVisibleNotes"), /Notitie voor de klant/);
});

test("the assistant shows both notes before the yes, and keeps them apart", async () => {
  const user = await signIn({ role: "owner" });
  const input = {
    clientId: (await makeClient()).id,
    startsAt: "2027-03-01T10:00:00+01:00",
    endsAt: "2027-03-01T18:00:00+01:00",
    roleNeeded: "sous_chef" as const,
    notes: "Marge bespreken",
    chefVisibleNotes: "Ingang aan de achterkant",
  };
  const ctx = { actor: { requestedByUserId: user.id } } as never;
  const question = shiftsCreate.describeAction!(input, ctx);
  assert.match(question, /De chef leest: "Ingang aan de achterkant"/);
  assert.match(question, /Voor kantoor: "Marge bespreken"/);
  await shiftsCreate.run(input, ctx);
  const [shift] = await db.select().from(shifts);
  assert.equal(shift!.notes, "Marge bespreken");
  assert.equal(shift!.chefVisibleNotes, "Ingang aan de achterkant");
});
