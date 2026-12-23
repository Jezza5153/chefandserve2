# MEMORY.md — de staat van het systeem

**This file owns:** what is true about the deployed system *right now* — environments, which
flags are on in production, the invariants you must not break, what is known-broken, and what
is waiting on a decision.

**It does not own:** history (→ [docs/history/PR-LEDGER.md](docs/history/PR-LEDGER.md)) ·
counts (→ [docs/STATE.generated.md](docs/STATE.generated.md)) · how the AI works
(→ [AI.md](AI.md)) · step-by-step flows (→ [WORKFLOW.md](WORKFLOW.md)) · the rules an agent
must follow (→ [CLAUDE.md](CLAUDE.md)).

If you are about to type a number into this file, it belongs in `STATE.generated.md`.
If you are about to describe something that shipped, it belongs in the PR ledger.

---

## State right now

_Last verified against production: 2026-07-26 (flags re-verified after the evening flips)._

| | |
| --- | --- |
| Prod DB branch | `ep-icy-scene` (Neon, eu-west-2) |
| Dev DB branch | `ep-green-mouse` |
| Hosting | Vercel (web) · Railway (`workers/supervisor.ts`) |
| Migration head on `main` | see [STATE.generated.md](docs/STATE.generated.md#schema) |
| Roster in prod | **215 chefs** (204 uit Medewerkers.csv #335; 24 zonder vakniveau) · **189 dragen de oud-systeem-kennis** (communicatie-notes + gewerkte uren, ShiftManager-extract 2026-07-27) · 3 archived |
| Klanten in prod | **47 actief** (41 geïmporteerd uit export_debiteur_contacten.csv — Baut ×4 / Park Plaza ×2 als aparte venues; 61 contactrollen; 6 bedrijven hadden alleen interne C&S-contacten — echte namen+telefoons staan inmiddels in de notes via de ShiftManager-extract) · **alle 41 verrijkt** met favorieten/blacklists (met redenen), briefings, tarieven, betaaltermijnen en relatie-historie uit het oude systeem |
| Oud systeem (ShiftManager) | **Draait nog parallel** — boekte 381 diensten in juli 2026. Het archief in `legacy_ops_months`/`legacy_client_totals` loopt 2022-01 t/m 2026-08 (de laatste maand is nog niet afgerond — daar staat alleen wat al geboekt is). Een klant die daar boekt maar hier ontbreekt is **niet overgezet**, geen verloren klant: `ops.history` (view per_klant) geeft de status. Naam-koppeling loopt via `domain/legacy-match.ts` op **insluiting**, nooit op gelijkenis — losser matchen koppelde het Amstel Hotel aan Van der Valk. Tel de twee systemen nooit bij elkaar op. |
| Nieuwe vlaggen (allemaal UIT) | `BULK_MESSAGE_ENABLED` (groepsbericht aan chefs) · `INVOICE_REMINDERS_ENABLED` (aanmaningen; `?dryRun=1` op `/api/cron/invoice-reminders` toont wie er aangemaand zou worden zonder te versturen). Toeslagen hebben géén vlag maar zijn leeg: `/admin/business/toeslagen` rekent niets tot er een regel aanstaat. |
| Assistant | Runs on OpenAI there (`gpt-5.4`, second choice `gpt-4.1-mini`) and gives no answers: no credit. See "The assistant" below |
| 2FA | `TOTP_ENFORCE=true` |

**Waiting on a person, not on code:**

0. **The assistant is waiting for a supplier.** It has given no answers since 27 July 2026: the
   OpenAI account has no credit. Decided on 22 December 2026: move to Claude, do not top up OpenAI.
   The code can run on Claude. What a person has to do, in this order:
   - decide where data about chefs and clients may be processed, and sign the agreement with the
     supplier. The API of Anthropic has no EU setting (`docs/ai/claude-build-spec.md`, §1);
   - put the assistant and its supplier in the public privacy texts: `/privacybeleid`, `/privacy-chef`
     and `/privacy-klant` do not name them;
   - open an account in the name of the company, with credit and a monthly limit;
   - before the deploy with the new assistant: migration `0086_ai_threads` on production, checked in
     `information_schema`;
   - in Vercel: `ANTHROPIC_API_KEY`, `AI_PROVIDER=anthropic`, `AI_AUDIENCE` and
     `AI_DAILY_BUDGET_USD`. A key in the field of the other supplier stops the whole site;
   - in GitHub: a separate key as the secret `ANTHROPIC_API_KEY`, so pull requests are tested again.
   The steps after that are under "Switching on" in `docs/ai/claude-build-spec.md`.

1. **`RESEND_INBOUND_SECRET`** — needs setting on the Resend dashboard webhook. The whole
   inbound-mail pipeline (svix webhook → `inbound_messages` → inbox UI → AI tool) is built
   and dark behind it.
2. **Replace the OpenAI key.** Make a new one and update Vercel and the local `.env.local`, or withdraw
   the key when nothing uses OpenAI any more.
3. **Leave `OPENAI_API_KEY` off Railway.** `workers/embedding-refresh.ts` would then send names and notes
   of chefs and clients to OpenAI to make vectors. The plan is to search without vectors. Until that is
   built, `chefs.semantic_search` and `clients.semantic_search` find nothing, and `knowledge.search`
   looks for the literal words.

_Resolved 2026-07-26: migration `0076` applied to prod (verified via information_schema).
`I18N_ENABLED`, `KPI_FORECAST_ENABLED`, `MATCHING_TAGS_ENABLED`, `MATCHING_RELIABILITY_ENABLED`
flipped on (beta, no users). The prod flag table below predates these flips for the four names
listed._

---

## Feature flags in production

Verified by pulling the production environment on 2026-07-26. This table is the *only*
authoritative statement of prod flag state — code defaults tell you nothing, because an unset
flag is off and most of these are `.optional()` with no default.

**ON in prod**

`BOARD_ENABLED` · `CHEF_OPEN_SHIFTS_ENABLED` · `CHEF_WHATSAPP_ENABLED` · `CLOCKOUT_DIGEST_ENABLED` ·
`COMPLIANCE_HARDGATE_ENABLED` · `DND_DURING_SHIFT_ENABLED` ·
`EMERGENCY_CLAIM_ENABLED` · `EMERGENCY_MODE_ENABLED` · `MATCHING_FAVORITES_ENABLED` ·
`MATCHING_MARGIN_GUARD_ENABLED` · `MATCHING_PREFS_ENABLED` · `OFFER_EXPIRY_SWEEP_ENABLED` ·
`KLANT_BLACKLIST_GATE_ENABLED` (env geverifieerd gezet 2026-07-27; het gate-gedrag zelf
vaart pas mee met de Batch A-deploy) ·
`ONBOARDING_NUDGE_ENABLED` · `SHIFT_REMINDERS_ENABLED` ·
`SHIFT_SIGNALS_ENABLED` · `WEB_PUSH_ENABLED`

**DARK in prod** (declared in `src/lib/env.ts`, never set → off)

| Flag | What stays off | Notable? |
| --- | --- | --- |
| `I18N_ENABLED` | the whole NL/EN layer | **yes** — the newest large surface in the repo is not live |
| `MATCHING_TAGS_ENABLED` | skill-tag scoring | moot anyway: no prod chef has skill tags |
| `MATCHING_RELIABILITY_ENABLED` | no-show / reliability scoring | the data exists; the signal is unused |
| `KPI_FORECAST_ENABLED` | the 48-hour forecast card | |
| `ARRIVAL_TRUST_ENABLED` | arrival-trust signals | needs an AVG/DPIA call first |
| `CLOCK_OUT_RECOVERY_ENABLED` · `MONEY_EXPLAINER_ENABLED` · `REMINDERS_ENABLED` · `REPLACEMENT_HANDOVER_ENABLED` | | |

Eight further `*_ENABLED` flags are read straight off `process.env` and are **not** in the zod
schema, so a typo in one fails silently — listed in
[STATE.generated.md](docs/STATE.generated.md#feature-flags).

**The assistant**

What each setting means: [AI.md](AI.md), section 10.

| Setting | In production | Good to know |
| --- | --- | --- |
| `AI_ENABLED` | on | |
| `AI_AUDIENCE` | new, not set yet | Not set means only the owner. It replaces `PLANNER_AI_ENABLED` (was on) and `CHEF_AI_CHAT_ENABLED` (was off), which nothing reads any more. **With the next deploy planners and clients lose the assistant** unless they are in this list |
| `AI_PROVIDER` | new, not set yet | Not set means OpenAI |
| `ANTHROPIC_API_KEY` | does not exist yet | |
| `AI_DAILY_BUDGET` | 25 | Dollars a day. `AI_DAILY_BUDGET_USD` is the new name and wins when both are set |
| `AI_WATCHDOG_ENABLED` | on | Works without a model |
| `AI_SHORTLIST_ACTIONS_ENABLED` | on | Buttons under an answer of the assistant, so nothing to see until it answers |
| `AI_MEMORY_MINING_ENABLED` · `CV_AI_PROFILING_ENABLED` | on | Do nothing until a supplier works |
| `AI_PREPLAN_ENABLED` | off | |

---

## Known broken / drift

| What | Detail | Status |
| --- | --- | --- |
| Search by meaning | `chefs.semantic_search` and `clients.semantic_search` find nothing: the profiles have no vectors, because the worker that makes them has no OpenAI key. | on purpose, see "Waiting on a person" 3 |
| Availability data | `chef_availability` has **0 rows** in prod. "No row = available", so nothing is ever excluded and "wie kan zaterdag?" cannot be answered. | open — a data/product problem, not a code one |
| "Filled" means three different things | `platform-rollups.ts` (confirmed+completed, capped) · `metrics-snapshot.ts` (confirmed+completed, **uncapped** → `filled_slots` can exceed `slots_count`) · `demand-forecast.ts` (confirmed only, capped). | open — blocks any fill-rate KPI |
| Migration bookkeeping ≠ DDL | Dev recorded `0073` as applied but lacked its column; prod is missing `0076`'s table. Record counts prove nothing — verify via `information_schema`. | dev repaired; prod pending |
| Worker liveness is checkable | Railway workers audit under DOMAIN action names (`metrics_snapshot.run`, `integration.outbox_delivered`), **not** a `worker.` prefix — filtering on `worker.%` finds three of them and looks like an outage. Several also audit only when they actually do work, so zero rows ≠ not running. Verified 2026-07-26: metrics-snapshot 53× (last 21h), embedding-refresh 61× (last 18h), RAG ingest daily. | healthy |
| Cron double-trigger | `clockout-digest` and `shift-reminders` fire from Railway *and* Vercel. Harmless only because both routes are idempotent. | accepted — keep them idempotent |
| `CLAUDE.md` rating rule | says `ratingCount≥5`; code says `3` (`src/lib/rating-tags.ts`). | fix CLAUDE.md |

---

## Critical invariants

**Security**

1. `TOTP_ENFORCE=true` is live. Every internal user with `totp_enabled` gets a 12h device
   cookie; the v2 format carries `enrolledAtMs`, so an admin reset invalidates every device
   cookie on the next request.
2. Password reset bumps `permissions_version` → invalidates the JWT on other devices.
3. 2FA reset bumps `permissions_version`, wipes the secret and the recovery codes, and sets
   `totp_enrolled_at = null` (which kills v2 cookie validation).
4. Recovery intents are purpose-bound: a forgot-password token cannot be used for lost-2FA,
   or vice versa. Single-use, atomic via `UPDATE … WHERE consumed_at IS NULL`.
5. **Auth IS the lookup.** No chef/client id ever comes from form data — resolve the entity
   from `session.user.id → entity.userId`.
6. State transitions are atomic: `UPDATE … WHERE id = ? AND status = '<expected>'`. Zero rows
   updated means the request was stale — reject it.

**Operational**

1. No external API call inside a business mutation. Approve hours → DB update + outbox
   enqueue; a worker delivers.
2. Idempotency key on every outbox row: same `(eventType, entityId, action)` → same key, so
   re-enqueueing is a no-op.
3. Append-only after export. Once `shift_hours.status = 'exported'`, only
   `shift_hour_corrections` may change it.
4. External system ids live in `external_refs`, never on entity tables.
5. Every email send creates an `email_messages` row; the Resend webhook updates its status.
6. No raw backend statuses in the UI — pipe through `humanStatus()` / `getClientShiftLabel()`.

---

## Open questions

Decisions that need a person. Resolved ones move to the PR ledger.

1. **Payingit API spec** — not publicly documented. CSV export first; live API when they give
   us docs.
2. **Accounting platform** — Exact / Moneybird / AFAS? The adapter pattern supports any.
3. **Legal text for the AVG modals** — placeholders + TODO; a lawyer fills these in.
4. **Cancellation severity thresholds** — 48h/24h/same-day in
   `src/lib/cancellation-severity.ts`; tune after a month of real use.
5. **iOS/Android calendar-subscription UX** — needs a manual test on a real device.
6. **How do matching attributes get filled?** No intake path writes `vakniveau`, `skillTags`,
   rate, radius or geo. Chef self-declares, admin sets at intake, or CV extraction
   auto-applies? This blocks any richer matching.
7. **Does a hard requirement exclude or only demote — on the SHIFT path?** In
   `shifts.suggest_chefs` / `findMatchesForShift`, `minExperience` and `languageRequired` do
   neither: they append a warning with no effect on rank, and a chef with no languages
   recorded passes a language requirement without even that. `chefs.match_requirement` (#320)
   settles it the other way — hard requirements exclude, into a reported near-miss tier.
   Worth aligning the shift path once that has been used in anger.

### Low-priority follow-ups

- `/client/templates` over-fetches `shift_template_exceptions` with no where-clause to build a
  lookup map. Only the caller's own templates render, so there is no cross-tenant exposure.
- `client_submissions` has no `clientId` FK on older rows; portal scoping falls back to
  matching `companyName`. Not an IDOR, but two clients with the same name would collide.

---

## How to update this file

Do **not** append a row here after every PR — that is what turned this file into 204KB of
unreadable ledger while the state sections rotted.

1. Always: append one line to [docs/history/PR-LEDGER.md](docs/history/PR-LEDGER.md).
2. Always: run `npm run docs:state` and commit the regenerated file.
3. Only when a **fact about the world changed** — a flag flipped on prod, an open question
   answered, an invariant added, something newly known-broken — edit the relevant section
   here and re-date "Last verified".

One fact per line, ~300 characters max. If a fact already lives in another doc, link to it.
