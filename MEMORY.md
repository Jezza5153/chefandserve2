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
| Klanten in prod | **47 actief** (41 geïmporteerd uit export_debiteur_contacten.csv — elke vestiging van een keten apart; 61 contactrollen) · **alle 41 verrijkt** met favorieten/blacklists (met redenen), briefings, tarieven, betaaltermijnen en relatie-historie uit het oude systeem |
| Oud systeem (ShiftManager) | **Draait nog parallel** — boekte 381 diensten in juli 2026. Het archief in `legacy_ops_months`/`legacy_client_totals` loopt 2022-01 t/m 2026-08 (de laatste maand is nog niet afgerond — daar staat alleen wat al geboekt is). Een klant die daar boekt maar hier ontbreekt is **niet overgezet**, geen verloren klant: `ops.history` (view per_klant) geeft de status. Naam-koppeling loopt via `domain/legacy-match.ts` op **insluiting**, nooit op gelijkenis — losser matchen koppelde twee verschillende hotels aan elkaar. Tel de twee systemen nooit bij elkaar op. |
| Toeslagen | Hebben géén vlag maar zijn leeg: `/admin/business/toeslagen` rekent niets tot er een regel aanstaat. |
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
   - before the deploy with the new assistant: the migrations under "The next release" below;
   - in Vercel: `ANTHROPIC_API_KEY`, `AI_PROVIDER=anthropic`, `AI_AUDIENCE` and
     `AI_DAILY_BUDGET_USD`. A key in the field of the other supplier stops the whole site;
   - in GitHub: a separate key as the secret `ANTHROPIC_API_KEY`, so pull requests are tested again.
   The steps after that are under "Switching on" in `docs/ai/claude-build-spec.md`.

1. **`RESEND_INBOUND_SECRET`** — needs setting on the Resend dashboard webhook. The whole
   inbound-mail pipeline (svix webhook → `inbound_messages` → inbox UI → AI tool) is built
   and dark behind it.
2. **Replace the OpenAI key.** Make a new one and update Vercel and the local `.env.local`, or withdraw
   the key when nothing uses OpenAI any more.
3. **Drop the old search data.** Nothing fills or reads `ai_embeddings` and the columns `embedding`, `embedded_text_hash`
   and `embedded_at` on chefs, clients and shifts any more, but they hold texts about people. Dropping them is a release of
   its own, after this one. No worker needs `OPENAI_API_KEY`: take it off Railway if it is there.

---

## The next release

The code for this is finished and not live. Nothing below runs in production until somebody has done these steps.

**Migrations**, by hand and each checked in `information_schema`. All of them can be run twice. `npm run db:migrate`
would take 0088 and 0090 along, so do not use it before the release.

| When | File | What it brings |
| --- | --- | --- |
| Before | `0085_one_live_line_per_hour` | An hour can be on one invoice and in one payroll batch only. First the checks at the top of the file |
| Before | `0086_ai_threads` | The chats of the assistant |
| Before | `0087_invoices_corrections_agreements` | Invoices that are final, credit invoices and payments (`invoice_payments`), corrections of hours, what a chef invoice is for (`chef_invoice_items`), what a client agreed to. First the checks at the top |
| Before | `0089_round6` | `ai_facts`, `dossier_notes` and `office_reminders`, and columns to put something back as it was, for a reminder about the agenda and for the reason why hours have no signature. First the checks at the top. The pages of a chef and a client, "Wat ik weet", planning and the nightly job use them |
| After | `0089_round6`, once more from "THE MOVE" on | What people let the assistant remember or put on their own list in the meantime comes along |
| After | `0090_one_login_sane_shifts` | A login opens one chef and one client, a shift ends after it starts and asks for somebody. First the checks at the top |
| After | `0088_invoice_period_index` | A client can get more than one invoice for a period. Run too early, it stops the making of invoices |

**Settings and data that cannot wait**

- `APP_ENV=production` on Railway. Without it no mail leaves a background job.
- `SHIFT_REMINDERS_SEND=true` and `OFFER_EXPIRY_SWEEP_SEND=true`. Both jobs are on, but with only `_ENABLED` a run is a
  trial from this release on: it says who would get what and sends nothing.
- `JOTFORM_WEBHOOK_SECRET` when somebody still uses an old Jotform form: without it those forms are closed.
- `AI_AUDIENCE`, see "The assistant" below.
- Our own company data on `/admin/business/bedrijfsgegevens`. As long as something is missing there, no invoice can be
  issued; the page of the invoice says what.

**New switches.** None of them is set yet. A value the site cannot use counts as not set, with a line in the log.

| Switch | What it does when it is on |
| --- | --- |
| `CLIENT_PORTAL_NEW_ENABLED` | The new client portal: its menu, the page to sign hours, more fields when asking for a chef |
| `CLIENT_INVOICE_DETAILS_ENABLED` | A client sees the PDF, the open amount and the order number of an invoice |
| `CLIENT_TERMS_ENABLED` | The agreed rate and the version of the terms in the confirmation mail and on the shift page of a client |
| `WAADI_NOTICE_ENABLED` | The sentence in that mail about chefs on loan, for shifts from 1 January 2027 |
| `CLIENT_CANCEL_FEE_ENABLED` | A client who cancels sees what that costs before sending it |
| `SHIFT_NEWS_CHEF_ENABLED` | Chefs hear what changes about their shift, and can be asked again when it became another shift than they said yes to |
| `SHIFT_NEWS_CLIENT_ENABLED` | Clients hear what changes about their shift |
| `HOURS_CORRECTION_NOTICE_ENABLED` | Chef and client see a correction of approved hours on their pages with hours and money, and hear of it |
| `WORKING_TIME_HARDGATE_ENABLED` | Too long a day or too little rest stops a plan, and too little rest in a week needs a reason. Off, and always for a zzp'er: a warning |
| `DOCUMENT_REVIEW_REQUIRED` | Only a copy of an ID that the office checked counts |
| `DOCUMENT_CHEF_MESSAGES_ENABLED` | A chef hears that a document is refused or runs out. Vercel and Railway |
| `BULK_INVITE_ENABLED` | The office invites several chefs to the portal in one go, each with a welcome mail. Off: the page only shows who would get one |
| `INVOICE_REMINDERS_SEND` | With `INVOICE_REMINDERS_ENABLED`: reminders about late invoices really go out |
| `HEALTH_ALERTS_ENABLED` | A mail and a bell for the super admin when a job, the mail or the backup stops. Vercel only |
| `BACKUP_ENABLED` | The nightly backup. Railway only, with its own key and bucket ([workers/README.md](workers/README.md)) |
| `MAIL_REDIRECT_TO` | Not for production: the one mailbox that gets all mail of a test site ([staging.md](docs/ops/staging.md)) |
| `AI_READER_ENABLED` | "Vul in" on the page for a new shift, for a pasted message or a mail, and `inbound.list` with one mail |
| `PORTAL_QUESTIONS_ENABLED` | Fixed questions with their answer on the start pages of chefs and clients. No assistant needed |
| `AI_PREPARED_ENABLED` | The list "Klaar voor jou" on the start page of the office and on Planning, with a button that prepares a reminder |
| `OFFICE_REMINDERS_ENABLED` · `OFFICE_REMINDERS_SEND` | Somebody at the office hears about their own list and agenda. The second one really sends |
| `NIGHTLY_CHECKS_ENABLED` | Looks every night whether hours, rates and invoices add up |
| `AI_ACTS` | In which parts of the work the assistant may act by itself: planning, hours, money, chefs, clients, office. Every one of them has tools. A wrong word stops the site from starting |

`AI_TOOL_SEARCH_ENABLED` lets Claude look up the tools it seldom needs, which makes a question cheaper. Leave it off until both parts
of `scripts/eval-ai.mts` were run with it off and on: it may only go on when nothing gets worse.

---

## Feature flags in production

Verified by pulling the production environment on 2026-07-26. This table is the *only*
authoritative statement of prod flag state — code defaults tell you nothing, because an unset
flag is off and most of these are `.optional()` with no default. What is new and not set yet stands in
"The next release" above.

**ON in prod**

`BOARD_ENABLED` · `CHEF_OPEN_SHIFTS_ENABLED` · `CHEF_WHATSAPP_ENABLED` · `CLOCKOUT_DIGEST_ENABLED` ·
`COMPLIANCE_HARDGATE_ENABLED` · `DND_DURING_SHIFT_ENABLED` ·
`EMERGENCY_CLAIM_ENABLED` · `EMERGENCY_MODE_ENABLED` · `I18N_ENABLED` · `KPI_FORECAST_ENABLED` ·
`MATCHING_FAVORITES_ENABLED` · `MATCHING_MARGIN_GUARD_ENABLED` · `MATCHING_PREFS_ENABLED` ·
`MATCHING_RELIABILITY_ENABLED` · `MATCHING_TAGS_ENABLED` (no chef has skill tags, so it changes nothing) ·
`OFFER_EXPIRY_SWEEP_ENABLED` ·
`KLANT_BLACKLIST_GATE_ENABLED` (env geverifieerd gezet 2026-07-27; het gate-gedrag zelf
vaart pas mee met de Batch A-deploy) ·
`ONBOARDING_NUDGE_ENABLED` · `SHIFT_REMINDERS_ENABLED` ·
`SHIFT_SIGNALS_ENABLED` · `WEB_PUSH_ENABLED`

**DARK in prod** (never set → off)

| Flag | What stays off | Notable? |
| --- | --- | --- |
| `ARRIVAL_TRUST_ENABLED` | the phone of a chef checks whether they arrived | needs an AVG/DPIA call first |
| `BULK_MESSAGE_ENABLED` | one message to many chefs at once | the page shows who would get it |
| `CLOCK_OUT_RECOVERY_ENABLED` | asking a chef for the hours as soon as the shift is over | |
| `INVOICE_REMINDERS_ENABLED` | reminders to clients about late invoices | `?dryRun=1` on `/api/cron/invoice-reminders` shows who would get one |
| `MONEY_EXPLAINER_ENABLED` | the page that explains gross, net and freelance pay | |
| `REMINDERS_ENABLED` | the reminder rules of the office: birthdays, documents | |
| `REPLACEMENT_HANDOVER_ENABLED` | telling a chef who is taken off a shift not to come | |

**State not looked up**, so check it before you count on it: `RATING_FOLLOWUP_ENABLED` (a rating of three stars or lower
puts a call on the agenda of the owner) · `RETENTION_ENABLED` with `RETENTION_DRY_RUN` (cleaning up old data) ·
`AVG_CONSENT_ENFORCED` (no portal without agreeing to the use of data) · `JOTFORM_WEBHOOK_SECRET` · the reminders about
hours that wait (to chef, client and office) and to chefs about their availability: the owner turns those on or off on
`/admin/business/instellingen`, and `HOURS_REMINDERS_ENABLED=false` or `AVAILABILITY_REMINDERS_ENABLED=false` on Railway
stops them all the same.

A few flags are read straight off `process.env` and are **not** in the zod schema, so a typo in one fails silently —
listed in [STATE.generated.md](docs/STATE.generated.md#feature-flags).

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
| `AI_PREPLAN_ENABLED` | off | Drafts on the planning board for the coming week |
| `AI_ACTS` · `AI_READER_ENABLED` · `AI_PREPARED_ENABLED` · `AI_TOOL_SEARCH_ENABLED` | new, not set yet | See "The next release" |

---

## Known broken / drift

| What | Detail | Status |
| --- | --- | --- |
| Availability data | `chef_availability` has **0 rows** in prod. "No row = available", so nothing is ever excluded and "wie kan zaterdag?" cannot be answered. | open — a data/product problem, not a code one |
| Migration bookkeeping ≠ DDL | A migration can be recorded as applied while its column or table is not there (dev with `0073`, prod with `0076`). Record counts prove nothing — verify via `information_schema`. | both repaired; keep checking |
| Worker liveness is checkable | Railway workers audit under DOMAIN action names (`metrics_snapshot.run`, `integration.outbox_delivered`), **not** a `worker.` prefix — filtering on `worker.%` finds three of them and looks like an outage. Several also audit only when they actually do work, so zero rows ≠ not running. From the next release on every job also writes its last outcome, shown on `/admin/system/health`. Verified 2026-07-26: metrics-snapshot 53× (last 21h), and the other jobs that ran then. | healthy |
| Next.js 15.5 can miss that a page has arrived | The React inside it (19.2 canary) sometimes loses the signal: a link or filter does nothing, or a button stays on "Even geduld…" while everything was saved. `src/components/WakeUp.tsx` (in the root layout) makes React look again every second, but only while the browser is idle: an update during a heavy page makes React start that page over, for ever. Only shows in the built site, not in `npm run dev`. | worked around — remove `WakeUp` with Next.js 16, its React keeps the signal |
| Cron double-trigger | Some routes fire from Railway *and* Vercel ([which ones](docs/STATE.generated.md#scheduled-work)). Harmless only because those routes are idempotent. | accepted — keep them idempotent |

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
3. Approved hours are not rewritten. From approval on, a change is a row in
   `shift_hour_corrections`, and the difference goes into the next payroll batch and the next invoice.
   Read such hours with `currentHoursOf()` (`src/lib/domain/hours-corrections.ts`).
4. External system ids live in `external_refs`, never on entity tables.
5. Every email send creates an `email_messages` row; the Resend webhook updates its status.
6. No raw backend statuses in the UI — pipe through `humanStatus()` / `getClientShiftLabel()`.
7. An issued invoice is final. What is wrong is taken back with a credit invoice, and a payment is a
   row in `invoice_payments`.
8. Read an amount from a form with `parseEuroCents` and a percentage with `parsePercentBps`
   (`src/lib/euro.ts`), never with `parseFloat`.
9. Every route that puts a chef on a shift asks `checkPlacement()` after `lockForPlacement()`, inside
   its own `withTx` (`src/lib/domain/placement-guard.ts`). A program or a chef never passes a finding
   that needs a reason. Only the import from the old system looks at less: whether the chef is free then
   and whether the shift is full.
10. Who hears about a change to a shift is decided in one place: `tellShiftNews()`
    (`src/lib/domain/shift-news.tsx`), called after the commit.
11. A new automatic reminder goes through `runReminders()` (`src/lib/domain/reminder-run.ts`): `_ENABLED`
    is a trial, `_SEND` sends.

---

## Open questions

Decisions that need a person. Resolved ones move to the PR ledger.

1. **Payingit API spec** — not publicly documented. CSV export first; live API when they give
   us docs.
2. **Accounting platform** — Exact / Moneybird / AFAS? The adapter pattern supports any.
3. **Legal text for the AVG modals** — placeholders + TODO; a lawyer fills these in. The owner also
   decides, with a lawyer, on the texts a client gets with `CLIENT_TERMS_ENABLED` (`src/lib/terms.ts`),
   `WAADI_NOTICE_ENABLED` (`src/lib/lending-notice.ts`) and `CLIENT_CANCEL_FEE_ENABLED`, before those go on.
4. **Cancellation severity thresholds** — 48h/24h/same-day in
   `src/lib/cancellation-severity.ts`; tune after a month of real use.
5. **iOS/Android calendar-subscription UX** — needs a manual test on a real device.
6. **How do matching attributes get filled?** An application brings no `vakniveau`, `skillTags`, rate,
   radius or place on the map along. The office can fill them in on the page of the chef, the chef can
   give skills and radius, and a CV gives proposals. Is that enough, or does the intake have to ask? This
   blocks any richer matching.
7. **Does a hard requirement exclude or only demote — on the SHIFT path?** In
   `shifts.suggest_chefs` / `findMatchesForShift`, `minExperience` and `languageRequired` do
   neither: they append a warning with no effect on rank, and a chef with no languages
   recorded passes a language requirement without even that. `chefs.match_requirement` (#320)
   settles it the other way — hard requirements exclude, into a reported near-miss tier.
   Worth aligning the shift path once that has been used in anger.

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
