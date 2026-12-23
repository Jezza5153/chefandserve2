/** Which pages under docs/ai the assistant may answer from. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";

/** A plan or a design says how it might become, so it is no answer to how it works now. */
function isPlan(page: string): boolean {
  const top = readFileSync(page, "utf8").split("\n").slice(0, 10);
  const title = top.find((line) => line.startsWith("# ")) ?? "";
  return /\b(plan|roadmap|spec|vision|design)\b/i.test(title) || /not (yet )?built|design-only/i.test(top.join("\n"));
}

export const aiPages = (root = "docs/ai"): string[] =>
  ["", "tool-contracts", "workflow-playbooks"].flatMap((folder) =>
    readdirSync(join(root, folder))
      .filter((name) => name.endsWith(".md"))
      .map((name) => join(root, folder, name))
      .filter((page) => !isPlan(page)),
  );

/** Take pages out of the index that are not in this list (any more). Returns how many pieces went. */
export async function forgetOtherPages(pages: string[]): Promise<number> {
  const { rows } = await db.execute(sql`
    update ai_embeddings set superseded_at = now()
    where source_table = 'docs' and superseded_at is null
      and source_pk not in (select jsonb_array_elements_text(${JSON.stringify(pages)}::jsonb))
    returning source_pk`);
  return rows.length;
}
