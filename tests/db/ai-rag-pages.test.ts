/** What the assistant answers about the system comes from pages about how it works now. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";

import { aiPages, forgetOtherPages } from "../../scripts/lib/rag-pages";
import { useDatabase } from "../_support/db";

useDatabase();

test("contracts and playbooks go into the index, a plan does not", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pages-"));
  t.after(() => rmSync(root, { recursive: true }));
  for (const folder of ["tool-contracts", "workflow-playbooks", "elsewhere"]) mkdirSync(join(root, folder));
  const pages = {
    "README.md": "# The assistant\n\nHow the planning works.",
    "next.md": "# Build spec for reminders",
    "later.md": "# Reminders\n\nStatus: not built yet.",
    "drawing.png": "x",
    "tool-contracts/uren.md": "# Hours",
    "workflow-playbooks/uren.md": "x",
    "elsewhere/x.md": "x",
  };
  for (const [page, text] of Object.entries(pages)) writeFileSync(join(root, page), text);
  assert.deepEqual(aiPages(root).sort(), ["README.md", "tool-contracts/uren.md", "workflow-playbooks/uren.md"].map((page) => join(root, page)));
});

test("the page that says how the index is filled is in it", () => {
  assert.ok(aiPages().includes("docs/ai/rag-ingestion-contract.md"));
});

test("no page in the index says of itself that it is not built", () => {
  const pages = aiPages();
  assert.ok(pages.length > 30);
  const top = (page: string) => readFileSync(page, "utf8").split("\n").slice(0, 10).join("\n");
  assert.deepEqual(pages.filter((page) => /not (yet )?built|design-only/i.test(top(page))), []);
});

test("a page that is off the list leaves the index, notes about people stay", async () => {
  await db.execute(sql`create table ai_embeddings (source_table text, source_pk text, superseded_at timestamptz)`);
  await db.execute(sql`insert into ai_embeddings values ('docs', 'docs/ai/README.md', null), ('docs', 'docs/ai/plan.md', null), ('chefs', 'x', null)`);
  assert.equal(await forgetOtherPages(["docs/ai/README.md"]), 1);
  const { rows } = await db.execute(sql`select source_pk from ai_embeddings where superseded_at is null order by 1`);
  assert.deepEqual(rows.map((r) => r.source_pk), ["docs/ai/README.md", "x"]);
});
