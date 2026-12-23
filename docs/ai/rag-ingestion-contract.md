# The search index: how text gets in, is found and goes

For `knowledge.search`: finding notes by their meaning. Which sources are in it and who may see them is in
[rag-source-catalog.md](rag-source-catalog.md). The code is `src/lib/ai/rag/`.

**What it needs.** An OpenAI key with credit, also when Claude answers the chat: Claude makes no vectors. Without it
nothing is added, and `knowledge.search` looks for the literal words in the notes of chefs, clients and conversations
(`read-model/knowledge-keyword.ts`). It says which of the two it did.

The `embedding` column on chefs, clients and shifts is something else: `workers/embedding-refresh.ts` fills it for
`chefs.semantic_search` and `clients.semantic_search`, from the name, profile and notes as typed, without cleaning. This
page is not about that.

## Storage shape

Table `ai_embeddings`. Drizzle does not know vectors, so it is made by hand with `drizzle/manual_ai_embeddings.sql`
(`scripts/apply-ai-embeddings.mts`), outside the migration journal. A new database does not have it until then.

| Column | Meaning |
| --- | --- |
| `chunk_text`, `embedding` | A piece of text without contact details and numbers (names stay), and its vector (1536 numbers, `text-embedding-3-small`) |
| `source_table`, `source_pk`, `field`, `chunk_index` | Where it comes from |
| `tenant_scope` | Who it belongs to: `chefId:<id>`, `clientId:<id>` or `internal` |
| `visibility` | Who may see it (§Visibility enum of the catalog) |
| `redaction_version` | With which rules personal data was taken out |
| `content_hash` | To see whether the text changed |
| `superseded_at` | Filled when a newer version took its place |

A piece belongs to one owner. The office finds all owners, a chef or client only their own.

## Chunking

`chunk.ts` cuts text at about 2000 characters with an overlap of 200, never above 4000, and looks for the end of a
paragraph or sentence. Our own documents are cut at their headings, and each piece starts with the path of headings above
it.

## Per source

`sources.ts` holds for each source the query, the text that is made of a row, the owner and the visibility. The text
starts with what it is about, for example the chef or the client, so a piece can be understood without the rest. CVs
(`ingestCvs`) are only read when the chef uploaded them, as a PDF with text; scans are not read.

## Redaction

`redact.ts` takes these out before the text is stored or sent: mail address, phone number, IBAN, btw number, card number,
BSN, date of birth and postcode. When more than 30% of a text would go, the text is not indexed.

- Patterns cannot find everything. A name, a street or a story about somebody's health stays in, so a note with such
  things does not belong in the notes.
- Changed the rules? Raise `REDACTION_VERSION`. Then everything is made again on the next run.

## Retrieval rules

`retrieve.ts` turns the question into a vector and takes the pieces that are closest.

1. Only for somebody who is logged in. Without the right to read about chefs or clients there is no answer, and the
   question does not go to OpenAI either.
2. Owner, visibility and the rights of the colleague are part of the query. What somebody may not see is not even
   compared, and nothing comes back from the file of a chef or client who was removed. What was written with a client
   about a shift stays with that client. The search for literal words keeps to the same rules.
3. Pieces with `superseded_at` do not count.
4. At most 12 pieces when nothing is asked, never more than 20.
5. Every piece comes with its source, and the assistant names it: "in een notitie over deze chef".
6. A piece is a memory, not the current state. For a status, date or amount the assistant asks a tool.

What comes back is text by others: it is marked as such and holds no instructions for the assistant.

## Refresh + retention

- `GET /api/cron/rag-ingest` goes over all sources every night and answers with an error when OpenAI makes no vectors.
  Two schedulers call it; a second run finds nothing to do.
- A row with the same text is skipped. For a changed row the new pieces are made first and the old ones are set aside
  after that, so a failed run leaves the old text searchable.
- Our own documents are only added by `scripts/rag-ingest.mts`, by hand: the server does not have those files. It takes
  the list in that script and the pages under `docs/ai/`. A page there that says in its title or first lines that it is a
  plan, a design or not built is left out (`scripts/lib/rag-pages.ts`). A page that is gone leaves the index.
- `workers/retention.ts` deletes pieces that were replaced more than 30 days ago, and pieces of which the source was
  removed.
- Each run writes `ai.indexing_completed` with the counts in the audit log.

## Reindex triggers requiring synchronous reembedding

Not everything can wait for the night. When a person is erased, all pieces that belong to them, come from their rows or
name them are deleted at once, together with the rest (`eraseSearchVectors` in `src/lib/domain/privacy-erasure.ts`).

## Pre-flight

Before changing the index:

- [ ] `scripts/smoke-ai-rag.mts`: taking out personal data, cutting, and who may see what. Needs no key.
- [ ] `scripts/smoke-ai-rag-retrieval.mts`: only allowed sources in the table, one chef never finds another, erasing
      leaves nothing. Needs a test database; the part that searches also needs an OpenAI key.
- [ ] `scripts/smoke-ai-knowledge-access.ts`: searching by word respects the rights.
- [ ] The rows in the catalog say what the code does.

## What is planned

Searching without vectors, in the words of the notes, so that only one supplier is needed. See
[claude-build-spec.md](claude-build-spec.md), §9.
