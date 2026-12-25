---
paths:
  - "src/lib/db/**"
  - "drizzle/**"
---

# Database & migrations — working rules

## Workflow

1. Edit `src/lib/db/schema.ts` → `npm run db:generate -- --name <x>` → **inspect the SQL**.
2. Additive-only on shared tables (`clients`, `chefs`, `shifts`, `placements`): never DROP/ALTER columns owned by parallel chats — billing/payingit/invoices (invoicing chat), `clients.intel` (intel chat).
3. `npm run db:migrate` applies to DEV (`.env.local`, branch `ep-green-mouse`).
4. Migration numbers can collide across parallel chats — check `drizzle/meta/_journal.json` has exactly one entry per number before merging; renumber yours if theirs landed first.

## Postgres/Neon gotchas

- neon-http driver: NO interactive transactions. Atomic single statements (`UPDATE … WHERE status='expected'`, reject on 0 rows), `withTx` for mutation+audit pairing, or sequential + self-healing rollups.
- Enums: APPEND values only (code array order = DB order); `ALTER TYPE … ADD VALUE` can't run in a transaction with other statements.
- Partial unique index upserts: `ON CONFLICT (...) WHERE <predicate> DO NOTHING` — a bare ON CONFLICT against a partial index throws 42P10.
- Before adding a unique index over existing data: run the duplicate-preflight (`GROUP BY … HAVING count(*)>1`) and resolve dupes first (most-filled row wins, else newest `updated_at`).

## Which database a script touches

`scripts/lib/databases.mjs` holds the list of test databases. Every script that opens a database starts with one of:

- `import "./lib/test-db.mjs"` — test databases only, no way around it. All smokes, evals and the demo seed.
- `import "./lib/ops-db.mjs"` — also production, but only when started with `scripts/with-prod-env.sh <script>`.

`tests/unit/script-guard.test.ts` fails on a script without it. A new test branch: add its endpoint to the list.

## Applying to PROD

`drizzle.config.ts` refuses production unless `ALLOW_PROD_MIGRATION=1` stands in front of that one command.
dotenv does NOT override shell settings, so never `export` a production address: every script you start later in
that window would use it. Put the settings in front of the command:

```bash
npx vercel env pull /tmp/cs-prod.env --environment=production --yes
grep -oE 'ep-[a-z0-9-]+' /tmp/cs-prod.env | sort -u        # MUST print ep-icy-scene (prod). ep-green-mouse = dev → STOP.
PROD="$(grep -E '^DATABASE_URL_UNPOOLED=' /tmp/cs-prod.env | cut -d= -f2- | tr -d '"')"   # not exported on purpose
ALLOW_PROD_MIGRATION=1 DATABASE_URL="$PROD" DATABASE_URL_UNPOOLED="$PROD" npm run db:migrate   # applies only pending
unset PROD; rm /tmp/cs-prod.env                             # never leave prod secrets on disk
scripts/with-prod-env.sh src/lib/db/seed-forms.ts           # if forms changed (idempotent)
```

Verify afterwards via `information_schema` (table/column/enum present) — never assume.

## Manual migrations (OUTSIDE the drizzle journal)

`drizzle/manual_*.sql` are NOT tracked in `drizzle/meta/_journal.json` — `npm run db:migrate`
never applies them. They must be applied BY HAND, per Neon branch (psql or a one-off script).
Currently: `manual_pgvector_prep.sql` (pgvector extension), `manual_ai_embeddings.sql`
and `manual_legacy_ops_monthly.sql` (the legacy archive tables — hand-written because
drizzle-kit hung on its interactive rename prompt, so no snapshot exists for it)
(the RAG table — pgvector column type predates drizzle support). Both are applied on dev
(`ep-green-mouse`) AND prod (`ep-icy-scene`) as of 2026-06-10 (dev: 843 rows live).
⚠ A FRESH Neon branch created from scratch + `db:migrate` will silently miss these — RAG
ingest then fails nightly. Check `SELECT count(*) FROM ai_embeddings` when setting up a branch.
