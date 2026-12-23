/** The assistant searches notes only as far as the person who asks may read them. */
import assert from "node:assert/strict";
import { beforeEach, test, type TestContext } from "node:test";

import { sql } from "drizzle-orm";

import { searchKnowledgeForOwner } from "@/lib/ai/read-model/knowledge";
import { db } from "@/lib/db/client";
import { chefs, clients, contactLogs } from "@/lib/db/schema";
import { ROLE_GRANTS } from "@/lib/rbac/catalog";

import { useDatabase } from "../_support/db";
import { makeJob, makeUser } from "../_support/factories";
import { onFetch } from "../_support/preload";
import { settings } from "./_assistant";
import { ask } from "./_tools";

useDatabase();

// The index is made by hand on the servers, with vectors. Here a vector is text, and all are alike.
let made = false;
beforeEach(async () => {
  if (made) return void (await db.execute(sql`truncate ai_embeddings`));
  made = true;
  await db.execute(sql`create domain vector as text`);
  await db.execute(sql`create function alike(text, text) returns float8 language sql immutable as 'select 0.1::float8'`);
  await db.execute(sql`create operator <=> (function = alike, leftarg = text, rightarg = text)`);
  await db.execute(sql`create table ai_embeddings (source_table text, source_pk text, field text, chunk_index int default 0,
    tenant_scope text, visibility text default 'admin_only', chunk_text text, embedding vector default '[1]',
    indexed_at timestamptz default now(), superseded_at timestamptz)`);
});

const index = (kind: string, scope: string) =>
  db.execute(sql`insert into ai_embeddings (source_table, source_pk, field, tenant_scope, chunk_text)
    values (${kind}, 'x', 'notes', ${scope}, 'parkeren')`);

const KINDS = ["docs", "chefs", "chef_documents", "clients", "contact_logs", "shifts", "placements", "placement_comments"];

/** The same word in every kind of note, in the tables and in the index. */
async function notes() {
  const { client } = await makeJob();
  await db.update(chefs).set({ notes: "parkeren" });
  await db.update(clients).set({ notes: "parkeren" });
  await db.insert(contactLogs).values({ targetType: "client", targetId: client.id, channel: "phone", outcome: "spoken", note: "parkeren" });
  for (const kind of KINDS) await index(kind, `clientId:${client.id}`);
}

/** Embeddings on, or off as they are without a key. Gives what was sent to be turned into a vector. */
function meaning(t: TestContext): string[] {
  settings(t, { OPENAI_API_KEY: "sk-test" });
  const sent: string[] = [];
  t.after(
    onFetch((url, init) => {
      if (url !== "https://api.openai.com/v1/embeddings") return undefined;
      sent.push((JSON.parse(String(init?.body)) as { input: string }).input);
      return Promise.resolve(Response.json({ data: [{ embedding: Array(1536).fill(0.1) }] }));
    }),
  );
  return sent;
}

type Found = { via?: string; hits: { source: string }[] };
const kinds = (found: Found) => found.hits.map((h) => h.source.split(":")[0]!);
async function askAs(role: "owner" | "planner"): Promise<Found> {
  const user = await makeUser();
  const person = { requestedByUserId: user.id, requestedByRole: role, paServiceUserId: user.id, effectivePerms: new Set(ROLE_GRANTS[role]) };
  return (await ask<Found>("knowledge.search", { query: "parkeren", limit: 20 }, { channel: "dashboard", actor: person })).data;
}

test("a search by meaning gives a planner nothing about clients, and the owner everything", async (t) => {
  await notes();
  meaning(t);
  const planner = await askAs("planner");
  assert.equal(planner.via, "semantisch");
  assert.deepEqual(kinds(planner).sort(), ["chef_documents", "chefs", "docs"]);
  assert.deepEqual(kinds(await askAs("owner")).sort(), [...KINDS].sort());
});

test("a search by words keeps to the same line", async () => {
  await notes();
  const planner = await askAs("planner");
  assert.equal(planner.via, "trefwoord");
  assert.deepEqual(kinds(planner), ["chefs"]);
  assert.deepEqual(kinds(await askAs("owner")).sort(), ["chefs", "clients", "contact_logs"]);
});

test("somebody who may read chefs nor clients finds nothing, and the question stays here", async (t) => {
  await notes();
  const search = async () => kinds((await searchKnowledgeForOwner("parkeren", 20, { chefs: false, clients: false })) as Found);
  assert.deepEqual(await search(), []);
  const sent = meaning(t);
  assert.deepEqual(await search(), []);
  assert.deepEqual(sent, []);
});

test("rights on clients alone say nothing about chefs", async (t) => {
  await notes();
  meaning(t);
  const found = await searchKnowledgeForOwner("parkeren", 20, { chefs: false, clients: true });
  assert.deepEqual(kinds(found as Found).sort(), ["clients", "contact_logs", "docs", "shifts"]);
});

test("a kind of note nobody decided about is shown to nobody", async (t) => {
  meaning(t);
  await index("something_new", "global");
  assert.deepEqual(kinds(await askAs("owner")), []);
});

test("what the index still has from the file of a removed client or chef is not found", async (t) => {
  await notes();
  meaning(t);
  await index("docs", "global");
  await db.update(clients).set({ deletedAt: new Date() });
  assert.deepEqual(kinds(await askAs("owner")), ["docs"]);

  const { id } = (await db.query.chefs.findFirst())!;
  await index("chefs", `chefId:${id}`);
  await index("chef_documents", `chefId:${id}`);
  assert.deepEqual(kinds(await askAs("owner")).sort(), ["chef_documents", "chefs", "docs"]);
  await db.update(chefs).set({ deletedAt: new Date() });
  assert.deepEqual(kinds(await askAs("owner")), ["docs"]);
});
