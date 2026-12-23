/**
 * RAG ingestion — index every allowlisted source into ai_embeddings: redact → density-gate →
 * chunk → embed → soft-supersede + insert. Two passes:
 *   1. DB sources (chef/klant/dienst-notities + contactlogs) via ingestAll() — also the nightly
 *      Vercel cron's job (GET /api/cron/rag-ingest).
 *   2. Project docs (the list below + the pages under docs/ai that are no plan) via ingestDocs() —
 *      SCRIPT-ONLY (the Vercel cron can't reliably read repo files), re-run on doc changes. A page
 *      that is no longer on the list leaves the index.
 *
 *   npx tsx --env-file=.env.local scripts/rag-ingest.mts
 * Idempotent (content-hash skip). Needs OPENAI_API_KEY + DATABASE_URL.
 */
import "./lib/ops-db.mjs";
import { existsSync, readFileSync } from "node:fs";

import { config } from "dotenv";
config({ path: ".env.local" });

const { ingestAll, ingestDocs } = await import("@/lib/ai/rag/ingest");
const { aiPages, forgetOtherPages } = await import("./lib/rag-pages");

console.log("=== RAG ingestion ===\n");
console.log("── DB sources ──");
const result = await ingestAll({ onLog: (m) => console.log(m) });

if (!result.enabled) {
  console.log("\n✗ embeddings disabled (no OPENAI_API_KEY) — nothing indexed.");
  process.exit(1);
}

console.log("\n── project docs ──");
const docPaths: string[] = [];
// Only pages about how it works now. What is in docs/history/ (old plans, the PR ledger) stays out.
for (const p of [
  "MEMORY.md",
  "FEATURES.md",
  "AI.md",
  "WORKFLOW.md",
  "README.md",
  "CLAUDE.md",
  "docs/STATE.generated.md",
]) {
  if (existsSync(p)) docPaths.push(p);
}
docPaths.push(...aiPages());
const docs = docPaths.map((p) => ({ path: p, content: readFileSync(p, "utf8") }));
const docCounts = await ingestDocs(docs, { onLog: (m) => console.log(m) });
const forgotten = await forgetOtherPages(docPaths);

// Note: chef CVs are indexed inside ingestAll() above (the `cv:` line) — they ride the cron too.
console.log(
  `\n=== totals — DB sources + CVs: ${result.totals.indexed} chunks indexed · ${result.totals.unchanged} unchanged · ${result.totals.skippedPiiDense} skipped(PII) ` +
    `| docs: ${docCounts.indexed} indexed · ${docCounts.unchanged} unchanged (${docPaths.length} files) · ${forgotten} of other pages out ===`,
);
process.exit(0);
