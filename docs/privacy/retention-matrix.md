# Retention Matrix — chefandserve2.0

> How long each entity is kept (`bewaartermijn`) and why.
> Two things are decided in the code, not here. What stays after an art. 17 request:
> `src/lib/domain/privacy-register.ts`. What is deleted by itself: see "Enforcement" below.
>
> This document mirrors the shape of the **`retention_policies`** table in `src/lib/db/schema.ts`:
>
> ```ts
> retentionPolicies = pgTable("retention_policies", {
>   entityType:      text("entity_type").primaryKey(),   // e.g. "shift_hours"
>   retentionPeriod: text("retention_period").notNull(), // Postgres interval, e.g. "7 years"
>   legalBasis:      text("legal_basis").notNull(),
>   description:     text("description"),
> })
> ```
>
> Not every row below is in that table. `scripts/seed-retention-policies.mjs` makes the rows that are;
> `/admin/system/retention` shows them. `retention_period` is a **Postgres interval** (`'7 years'`, `'90 days'`).

## Principles

- **Fiscale bewaarplicht (legal hold):** payroll, hours and invoicing administration must be kept
  **7 years** (Belastingdienst). Some property/onroerend-goed records run **10 years** — n/a for current
  schema but noted for completeness. These rows are **NOT erasable** on a data-subject request.
- **Beginsel van opslagbeperking (storage limitation, art. 5(1)(e)):** everything else is kept
  **"niet langer dan noodzakelijk"** — operational data is purged once it no longer serves the purpose.
- **Toestemming/verantwoording (consent + accountability, art. 7(1) / 5(2)):** consent records are kept as
  long as the consent relationship exists **plus a reasonable proof window** after withdrawal.
- **Beveiliging/verantwoording (security + accountability):** `audit_log` is kept for a security/accountability
  window even though it references data subjects.
- **Records deleted in the app** (`chefs`/`clients`/`chef_documents` with `deletedAt`) keep their content until the
  worker removes them after the term, or until an erasure empties them. A chef or client with hours stays.

## Legend

| Mark | Meaning |
|------|---------|
| **HOLD (7y)** | Fiscale bewaarplicht — legal hold, NOT erasable on request |
| **Consent** | Kept for the consent relationship + proof window |
| **Security** | Kept for accountability/security, then purged |
| **Discretionary** | "No longer than necessary" — operator sets the clock to the shortest defensible window |

---

## Matrix

| entity_type | retention period | legal basis | what triggers the clock | notes |
|-------------|------------------|-------------|--------------------------|-------|
| `shift_hours` | `'7 years'` | **HOLD (7y)** — fiscale bewaarplicht (payroll/loonadministratie) | End of the boekjaar in which the hours were `exported` (or `admin_approved`) | Trust-chain backbone. Read-only after approval. **Never erase on request** — anonymise the linked chef instead, keep the financial row. |
| `payroll_batches` | `'7 years'` | **HOLD (7y)** — fiscale bewaarplicht (loon/facturatie) | End of the boekjaar of `exportedAt` | Aggregated payroll export. Legal hold. |
| `payroll_batch_lines` | `'7 years'` | **HOLD (7y)** — fiscale bewaarplicht | Follows parent `payroll_batches` | Per-chef/per-klant amounts. Legal hold. |
| `shift_hour_corrections` | `'7 years'` | **HOLD (7y)** — fiscale bewaarplicht | End of the boekjaar of the correction's `approvedAt`/export | Financial correction trail. Legal hold. |
| `shift_hour_surcharges` | `'7 years'` | **HOLD (7y)** — fiscale bewaarplicht | Follows the hours | Surcharges on hours. Legal hold. |
| `invoices` + `invoice_lines` | `'7 years'` | **HOLD (7y)** — fiscale bewaarplicht | End of the boekjaar of the invoice | An invoice never changes, so the name of the chef and of the contact person stay on it. The PDF in storage (`invoices/<id>/<number>.pdf`) has the same names and is kept as long as the invoice. |
| `invoice_payments` | `'7 years'` | **HOLD (7y)** — fiscale bewaarplicht | Follows the invoice | What was paid on an invoice and when. |
| `betaalbatches` + `betaalbatch_regels` | `'7 years'` | **HOLD (7y)** — fiscale bewaarplicht | End of the boekjaar of the payment | Who was paid, on which account (encrypted) and how much. |
| `chef_invoices` + `chef_invoice_items` | `'7 years'` when sent in, approved, paid, in a payment run or linked to work | **HOLD (7y)**; a draft or a rejected one has no term | End of the boekjaar of the invoice | With the file, and with which work the invoice is for. |
| `chef_expense_claims` | `'7 years'` when approved, paid outside the app, invoiced, in payroll or on an own invoice | **HOLD (7y)**; the rest has no term | End of the boekjaar of the claim | With the receipt. |
| `chef_vacation_requests` | `'7 years'` for approved holiday allowance | **HOLD (7y)**; leave has no term | End of the boekjaar of the request | Only the allowance is part of payroll. |
| `external_refs` | `'7 years'` for the Payingit number of a chef with hours | **HOLD (7y)** for that number; otherwise storage limitation | Follows the hours | Maps our id to the id in another system. On erasure everything goes except that number. |
| `data_processing_agreements` | `'7 years'` | **HOLD (7y)** — contractual + accountability | `acceptedAt` (or contract end) | Signed DPA per klant. Keep for the statutory/contract window. |
| `clients` | `'7 years'` | Administration (invoicing) | Client deleted in the app (`deletedAt`) | On erasure the contact person, mail, phone, billing mail, notes and how they found us are emptied. The company with `kvk`, `btw` and billing address stays a client. Who an invoice was sent to stays on the invoice itself. |
| `chefs` | `'7 years'` | Administration / storage limitation | Chef deleted in the app (`deletedAt`) | On erasure everything that may be empty is emptied, also BSN, IBAN and ID number, whether there are hours or not. The row stays without a name. Only the Payingit number stays when there are hours. |
| `chef_documents` | `'2 years'` | Storage limitation | Paper deleted in the app (`deletedAt`) | After the term the worker removes the row and the file. On erasure **all** papers go at once, also ID copies: the code holds none back. A paper that is not deleted has no end date. |
| `consent_log` | consent relationship + 3 years; the seed script writes `'7 years'` | **Consent** — art. 7(1) accountability | `acceptedAt`; proof window starts at consent withdrawal / account closure | Append-only. Keep proof of *what* was consented and *when* for a reasonable window after the relationship ends. The two terms still have to be made one. |
| `privacy_requests` + `privacy_request_messages` | `'3 years'` after closure | **Accountability** — proof the right was honoured | Request `status` reaches `fulfilled`/`rejected`/`withdrawn` | Keep the compliance record (and inbound/outbound correspondence) to demonstrate handling. Internal-note rows are staff-only. |
| `audit_log` | `'2 years'` | **Security** + accountability | Row `createdAt` | Retained for forensics/accountability; references actor + subject ids. |
| `error_log` | `'90 days'` | **Security** / ops (storage limitation) | Row `createdAt` (or `resolvedAt`) | Diagnostics only. Stacks/context may incidentally hold PII → short window. |
| `webhooks_received` | `'90 days'` | Discretionary — replay/forensics | Row `createdAt` / `processedAt` | Raw third-party payloads. Purge once the replay window passes; never export. |
| `email_messages` | `'2 years'` (admin/invoicing notices) / `'90 days'` (transactional) | Discretionary | `createdAt` / `lastEventAt` | Keep delivery records long enough for disputes. The text of a mail is not in it. On erasure the address is emptied. |
| `email_events` | `'90 days'` | Discretionary — delivery debugging | Follows parent `email_messages` (cascade) | Raw Resend webhook events. Short window. |
| `notifications` | `'1 year'` | Discretionary — storage limitation | `createdAt` | The bell in the app. Read or not makes no difference. |
| `chef_submissions` | `'2 years'` | Discretionary | `status` reaches `rejected`/`duplicate`, else `createdAt` | On erasure always emptied, also when it became a chef. |
| `client_submissions` | `'2 years'` | Discretionary | `status` reaches `rejected`/`duplicate`/`cancelled_by_client`, else `createdAt` | On erasure always emptied, also when it became a client. |
| `placement_comments` | `'2 years'` | Discretionary — operational, dispute window | `createdAt` | Visibility-scoped. `internal` comments stay internal; purge after the operational/dispute window. |
| `contact_logs` | `'2 years'` | Discretionary — operational memory | `createdAt` | Outcomes of calls and messages by the office. Internal; short window. |
| `client_contacts` | follows parent `clients` | Discretionary — contact directory | Client `deletedAt` / contact removal | Deleted on request. |
| `placements` | `'7 years'` if tied to logged hours, else `'2 years'` | Administration when invoiced; else storage limitation | Shift completion / last linked `shift_hours` | On erasure the row stays without a name; notes, reasons, score and the older versions of the agreement (`changed_from`, `before_draft`) are emptied. |
| `shifts` | `'7 years'` if invoiced, else `'2 years'` | Administration when billed; else storage limitation | `cancelledAt` / shift end / last invoice | Belongs to the company. On erasure the row stays; the contact on the work floor is emptied when that is the person, and the name and address are taken out of the rest. |
| `chef_availability` | `'1 year'` | Discretionary — operational | `date` in the past | Calendar history; purge stale rows; cascade on chef delete. |
| `shift_templates` + `shift_template_exceptions` | `'2 years'` after `active=false` | Discretionary — operational | Template deactivation / `lastGeneratedAt` | Recurring patterns; purge after deactivation window. |
| `client_change_requests` / `client_shift_change_requests` / `profile_change_requests` | `'7 years'` if it documents a billing/rate change, else `'2 years'` | Administration for finance/rate history; else storage limitation | Request decided (`decidedAt`) | On erasure the requests of a chef go, also about a rate. Those of a client stay with the company, without the contact details. |
| `ratings` | `'2 years'` (free-text) / stars kept | Discretionary — matching signal | `createdAt` | On erasure the text and the tags are emptied; the stars stay without a name. Internal-only feature. |
| `rate_limits` | `'7 days'` | Security — abuse prevention (storage limitation) | `updatedAt` (last hit) | Hashed keys only. No counter looks back longer than two hours. |
| `recovery_intents` / `auth_verification_tokens` | `'15 minutes'` (expiry) | Security — single-use credentials | `createdAt` / `consumedAt` | Expire/consume; no PII export. |
| `backup_runs` / `restore_drills` | `'2 years'` | Ops record-keeping | `createdAt` | Operator truth; checksums/paths only, no PII. |
| `integration_runs` | `'1 year'` | Ops / forensics | `createdAt` | Export-run history; ops data. |
| `ai_threads` (office) | `'90 days'` | Discretionary — storage limitation | `last_used_at` | Chats of the owner and the planner with the assistant. The whole chat goes, with its messages (`ai_thread_messages`) and the list of who it is about (`ai_thread_subjects`). Term still to be confirmed by counsel. |
| `ai_threads_portal` | `'30 days'` | Discretionary — storage limitation | `last_used_at` | The same for chats of chefs and clients. Not a table of its own, but a row in `retention_policies`. Term still to be confirmed by counsel. |
| `ai_actions` | content follows the chat; the row stays | **Accountability** — who approved what, and when | Follows the chat | When the chat goes, the input, the text of the card, the result, the fingerprint and `undo` are emptied. `undo` holds the old values to put a change back; it also goes when `undo_until` is over, whichever is first. The tool, the person, the answer and the times stay. There is no end date for the row yet. |
| `ai_embeddings` | `'30 days'` after replacement | Discretionary — a copy made from other tables | `superseded_at`, or `deletedAt` of the chef or client | The old search index, without direct contact details. Nothing fills or reads it any more. This term is fixed in the worker; what is left goes when the table is dropped. |
| `ai_facts` | `'1 year'` after it stops counting | Discretionary — storage limitation | `updated_at` when the status is not active, or `valid_until` | What the office wants remembered. What counts stays, however old. A remark about a chef and the rules "liever niet" and "graag" stop counting after 6 months, unless somebody named a day. "Niet meer bij deze klant" and a fact about a client have no end; after 12 months they are marked to ask again whether they still hold. A preference has no end. Term still to be confirmed by counsel. |
| `office_reminders` | `'1 year'` after it was ticked off | Discretionary — storage limitation | `done_at` | What somebody at the office wants to be reminded of. An open one stays. Term still to be confirmed by counsel. |
| `dossier_notes` | as long as the chef or client | Discretionary — operational memory | — | Notes of the office about one chef or client. No end date yet. Goes with the person, on erasure and when the chef or client is deleted for good. |
| `ai_feedback` / `ai_memory_proposals` | no term yet | Discretionary — improving the assistant | — | A thumb with the question and answer, and what the assistant suggested to remember. Deleted on erasure; counsel has to set a term. |
| `integration_outbox` | `'90 days'` after it is finished | Discretionary | `sentAt`, or `createdAt` when it was never sent | Holds the text of the message. The hours and lines themselves are in their own tables, so nothing of the administration gets lost. |

> **Note on entity_types not listed:** auth/config/RBAC tables (`users` credentials, `auth_accounts`,
> `auth_sessions`, `roles`, `permissions`, `role_permissions`, `user_roles`, `notification_routes`,
> `notification_prefs`, `integration_connections`, `user_recovery_codes`, `retention_policies` itself) are
> system/credential data, not data-subject retention targets — they live and die with the account/config and
> need no fiscal retention row. They are intentionally omitted from the `retention_policies` seed. The same goes for
> `ai_prompt_snapshots`: the fixed instruction to the assistant, the same for everybody, without personal data. And for
> the lists without a person: `forms`, `form_sections`, `form_fields`, `surcharge_rules`, `inboxes`, `legacy_ops_months`
> and `legacy_client_totals`.
>
> **As long as the login:** `user_permissions`, `user_settings`, `saved_searches`, `push_subscriptions`, `inbox_access`
> and `board_reactions`. An erasure deletes them.
>
> **As long as the chef or client:** `chef_metrics_daily` and `client_metrics_daily`, figures per day without a name.
>
> **Always:** `privacy_erasure_tombstones`, a hash of the mail address and the old ids. Without it a backup would bring
> somebody back. See [backup-erasure-policy.md](backup-erasure-policy.md).
>
> **No term yet**, although there is a person in them: `inbound_messages`, `profile_suggestions`,
> `profile_data_requests`, `agenda_events`, `match_intel`, `escalations`, `chef_field_values`, `chef_client_history`,
> `chef_client_prefs`, `chef_events`, `shift_interests`, `shift_signals`, `shift_arrival_checks`, `shift_hour_reviews`,
> `reminder_rules`, `reminder_sends`, `client_documents` (they go with a client that is deleted for good), `board_posts` with `board_post_images`, `dashboard_signal_state`,
> `ai_conversations` (nothing is written to it any more), and what the assistant remembers (`business_settings`).
> They stay until somebody asks for erasure; what happens then is in [pii-inventory.md](pii-inventory.md).

## Quick split: legal-hold vs discretionary

- **Legal hold (7y, NOT erasable on request):** `shift_hours`, `shift_hour_corrections`, `shift_hour_surcharges`,
  `payroll_batches`, `payroll_batch_lines`, `betaalbatches`, `betaalbatch_regels`, `invoices`, `invoice_lines`,
  `invoice_payments`, own invoices with their work, expenses and holiday allowance as said above, and the Payingit number
  of a chef with hours. The term ends on 31 December of the seventh year after the financial year. In the preview of an
  erasure the app counts from the year in which the newest row was made.
- **Stays without the person:** `chefs`, `placements`, `ratings` (stars), `shifts`, templates and requests of a company,
  and the company itself.
- **Agreement:** `data_processing_agreements` stays as proof between two companies.
- **Consent/accountability:** `consent_log` (relationship + proof window), `privacy_requests` +
  `privacy_request_messages` (proof window), `audit_log` (security window).
- **Discretionary ("no longer than necessary"):** everything else — submissions (pre-conversion),
  `placement_comments`, `contact_logs`, `notifications`, `chef_availability`, templates, `ratings` free-text, chats with
  the assistant, `ai_facts`, `dossier_notes`, `office_reminders`, diagnostics/webhooks/email events, and short-lived
  security tokens.

---

## Enforcement

The table above says how long we want to keep something. The weekly worker **`workers/retention.ts`** deletes what is past
its term, but only for the kinds it has a rule for:

| Kind | What goes | Term |
|------|-----------|------|
| `chef_documents` | Papers that were deleted in the app, with the file | The row in `retention_policies`. No row: nothing goes |
| `chefs` | Only rows that were already deleted in the app, and never while hours, placements, ratings, expense claims, own invoices, payments or approved holiday allowance point to them. The papers and every other file in the folder of the chef go first; the notes and facts about the chef go along | The row in `retention_policies`. No row: nothing goes |
| `clients` | Only rows that were already deleted in the app, and never while hours, invoices, expense claims or ratings point to them or to one of their shifts. The files in the folder of the client (`client_documents`) go first; the notes and facts about the client go along | The row in `retention_policies`. No row: nothing goes |
| `integration_outbox` | Messages that are finished | 90 days, or the row in `retention_policies` |
| `ai_threads`, `ai_threads_portal` | Chats that were not used, with the content of `ai_actions` | 90 and 30 days, or the row in `retention_policies` |
| `notifications` | Every message in the bell, read or not | 1 year, or the row in `retention_policies` |
| `ai_embeddings` | Text that was replaced, and text of a deleted chef or client | 30 days, fixed |
| `ai_actions` | Only `undo`; the row stays | Until `undo_until`, fixed |
| `ai_facts` | What does not count any more: refused, replaced, withdrawn, never answered, or past its last day | 1 year, or the row in `retention_policies` |
| `office_reminders` | Ticked off | 1 year, or the row in `retention_policies` |
| `rate_limits` | Counters nobody used since | 7 days, or the row in `retention_policies` |
| Reports of the assistant (PDFs under `reports/` in storage) | Every report, also the one with the names of the chefs. No table knows about them | 2 days, fixed. The link to a report works for 24 hours. The worker runs once a week, so a report can be there for up to 9 days |

For every other kind in the matrix nothing is deleted by itself yet, also not after 7 years. Old rows of `recovery_intents`
and login links nobody used (`auth_verification_tokens`) stay too. So do the packages somebody asked for with everything we
have about them (`privacy-exports/` in storage): only an erasure deletes those. A term for them still has to be chosen.

The worker has two switches on Railway: `RETENTION_ENABLED` (standard off) and `RETENTION_DRY_RUN` (standard on). Only with
the first on and the second off it deletes. Before that it does nothing, or only reports what it would delete.

**A file goes before its row, and never the other way round.** When a file cannot be deleted, the row of the paper, chef or
client stays, because only the row knows where the file is. The others go on. The next run tries again, and until then the job
stands as failed on the health page of the app. The same happens when the worker cannot reach the storage, or does not have
its keys (`R2_*` on Railway): then no paper, chef or client goes at all.

**What was deleted is in `audit_log`**, with the id, the kind and the number of files. Not the name of a file or a company.
Older rows can still hold those.

**A term it cannot read deletes nothing.** The worker wants a number with `days`, `weeks`, `months` or `years`. The database
would read "7" as seven seconds. The job then stops at that kind and says which one it is.

The rows in `retention_policies` are made by `scripts/seed-retention-policies.mjs`. `/admin/system/retention` changes a row
that is there, it does not add one. The script has a row for every kind above that has no fixed term, with the standard term.
Run it again after an update: it adds what is missing and leaves what the office changed.

People who were erased are erased again when a backup is put back, see [backup-erasure-policy.md](backup-erasure-policy.md).
