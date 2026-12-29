# PII Inventory — chefandserve2.0

> The reasoning behind AVG/GDPR data-subject requests (DSAR): data-export packages (art. 15 access /
> art. 20 portability) and erasure (art. 17).
>
> **The list the code works from is `src/lib/domain/privacy-register.ts`**: every table in the database, with
> what is erased, what stays and why, and what the person gets to see. Tables without a person are on the short
> list `NO_PERSON` there, with the reason. `tests/db/privacy-erasure.test.ts` compares both with the real
> database and fails when a table is missing. The tables below say the same with the reasons; where the two differ,
> the register is right. Who can read what is under "Who can read it".
>
> Two data-subject types hold PII: **chefs** and **klant contact persons**. Internal
> (office) users also have account PII but are not external data subjects.
>
> **Fiscal legal hold (`bewaarplicht`):** business + payroll administration must be kept
> **7 years after the end of the financial year** (10 years for some property/onroerend-goed records). A row
> with hours, payments or invoices is **NOT erasable on request**: it stays as it is, under legal hold. Redaction
> rule 6 lists them all. See `retention-matrix.md` for the term per kind.

## Legend

| Symbol | Meaning |
|--------|---------|
| **Yes** (Contains PII?) | Holds personal data of a chef and/or a klant contact person |
| **No** | Operational/system data, no direct personal data (may reference a userId — see notes) |
| **Indirect** | No PII columns itself, but rows are *about* a data subject (link/join table or reference) |
| **Full** (Export) | Requester's own data — include verbatim in the export package |
| **Redact** (Export) | Row may contain a *third party's* data — include only the requester's own context, strip/anonymise the other person |
| **Exclude** (Export) | Never export — security internals, raw provider payloads, or private admin notes |
| **Erase** (art.17) | Can be deleted/anonymised on a valid request |
| **Retain** (art.17) | Legal hold (payroll/hours/tax/accountability) — refuse erasure, keep until retention expiry |
| **Soft-delete** | Table has a `deletedAt` column: deleted in the app, but the row is still there. An erasure does not wait for that: it empties or deletes at once, files included |
| **art.15** | Right of access (broad — all personal data we hold about them) |
| **art.20** | Right to portability (narrower — only data *they provided*, processed by consent/contract, machine-readable) |

> **Identity-of-the-subject note.** chefs/clients use a `text` uuid PK; a `users` row may
> or may not be linked (`chefs.userId` / `clients.userId`, nullable). A DSAR resolver must
> fan out from BOTH the master record id AND the linked `users.id` to gather everything.

---

## Inventory

| Table | PII columns | Contains PII? | Export (access art.15) | Export (portability art.20) | Erase/anonymize (art.17) | Legal hold | Retention | Third-party-data risk |
|-------|-------------|---------------|-------------------------|------------------------------|---------------------------|------------|-----------|------------------------|
| **users** | `email`, `name`, `image`, `passwordHash`*, `totpSecretEncrypted`*, `calendarTokenSecret`* | Yes | Mail address, name and the day the account was made. Never the credentials (*) | Full (email, name) | Always emptied; the row stays without a person ("Verwijderde gebruiker", a made-up address), secrets gone, account off, open sessions ended | No (account itself) | Until erased; the empty row stays | Low — own account. Secrets (`passwordHash`, `totp*`, `calendarTokenSecret`) are **Exclude** always |
| **auth_accounts** | OAuth tokens (`access_token`, `refresh_token`, `id_token`) tied to userId | No (credentials) | Only which login service was linked | Exclude | Erase | No | While the account exists | Low — security internals, never export |
| **auth_sessions** | `userId` only | No | Exclude | — | Erase | No | Session expiry | None |
| **auth_verification_tokens** | `identifier` (= email) | Indirect | Exclude | — | Erase | No | Works 15 min. Used: the row is gone. Not used: it stays until erased | Low — short-lived magic-link token |
| **roles** | — | No | Exclude (system config) | — | Stays (fixed list) | No | Lifetime of system | None |
| **permissions** | — | No | Exclude (system config) | — | Stays (fixed list) | No | Lifetime of system | None |
| **role_permissions** | — | No | Exclude (mapping) | — | Stays (fixed list) | No | Lifetime of system | None |
| **user_roles** | `userId`, `grantedBy` (both internal users) | Indirect | Only when a role was given | — | Erase | No | While account active | Contains `grantedBy` (another admin): not in the package |
| **audit_log** | `userId` (actor), `impersonatorUserId` (who looked along as that person), `ip`, `userAgent`, `before`/`after` jsonb (may embed PII snapshots) | Yes | Exclude; the package says so | Exclude (not provided-by-subject) | Row **stays**: who, what, when and network address. `before`/`after` of rows about the person are emptied, except of rows about hours, corrections, payroll, payments, invoices, expenses and privacy requests | **Yes** (accountability) | 2 years in the matrix; nothing deletes it yet | **High** — holds actor id + other users' ids + arbitrary mutation snapshots |
| **error_log** | `userId`, `userAgent`, `context` jsonb (may incidentally hold PII), `stack` | No (diagnostics) | Exclude (security/ops internals) | Exclude | Erase the rows of this user | No | 90 days in the matrix; nothing deletes it yet | Stacks/context may name third parties — internal only |
| **webhooks_received** | `payload` jsonb = raw Jotform/Payingit body (names, emails, phones) | Yes (raw) | **Exclude raw payload** — point to the structured submission instead | Exclude | Row stays; `payload`, `headers` and the error are emptied when they name the person | No | 90 days in the matrix; nothing deletes it yet | **High** — raw third-party-shaped payload; never export raw bytes |
| **user_recovery_codes** | `codeHash` (bcrypt) tied to userId | No (credentials) | Exclude | Exclude | Erase (also when 2FA is reset) | No | While 2FA enrolled | Security internals — never export |
| **notification_routes** | `recipients` (array of admin emails), `updatedBy` | Indirect | Exclude (internal routing config) | — | The address of the person is taken out of the list; the rest stays | No | Config lifetime | Internal staff emails — not a data-subject export |
| **rate_limits** | `keyHash` = hmac(scope + email/ip) — **hashed, not raw** | No (pseudonymous) | Exclude | — | Stays: no person can be found with it | No | 7 days after the last use | Hashed only — no recoverable PII |
| **chef_submissions** | `fullName`, `email`, `phone`, address, `notes`, `rolesRequested`, `locationPreference`, `preferences`, `origin` (see below), `rejectedReason` (written by the office), `rawPayload` jsonb | Yes | The fields they filled in, and `origin`. **Exclude `rawPayload`** (raw form) and `rejectedReason` | Full (data they submitted) | Always emptied; the row stays without a person | No | 2 years in the matrix; nothing deletes it yet | Medium — `rawPayload` raw; `notes` is applicant free-text (own) |
| **client_submissions** | `companyName`, `contactName`, `email`, `phone`, `notes`, `location`, `clientReference` (order number), `origin` (see below), `rejectedReason` and `cancelledByClientReason`, `rawPayload` jsonb: a request from the portal keeps the times and the name and phone number of the contact on the work floor in it | Yes (contact person) | The fields they filled in, and `origin`. **Exclude `rawPayload`** and both reasons | Full (data they submitted) | Always emptied; the row stays without a person | No | 2 years in the matrix; nothing deletes it yet | Medium — `rawPayload` raw; company data mostly not personal |
| **chefs** | Name parts, `email`, `phone`, address with `latitude`/`longitude`, date of birth, BSN, IBAN and ID number (encrypted), `specialties`, `languages`, `preferences`, `avoidPreferences`, `availabilityNotes`, rate, `payingitEmployeeId`, `origin` (see below), what the office thinks: **`notes`**, **`intel`**, **`ownerTags`**, **`skillTags`** | Yes | Full profile, with `origin`, and BSN, IBAN and ID number readable. **Exclude `notes`, `intel`, `ownerTags`, `skillTags`** (private notes of the office; the package says so) | Full (profile data they provided) | Every column that may be empty is **emptied**, also BSN, IBAN and ID number; the name becomes "Verwijderde chef". The row stays, because hours and payments point to it | Only the Payingit number, and only when there are hours | Until erased; the empty row stays | **`notes`, `intel` and the tags = opinion of the office — never export.** Rate is contractual |
| **clients** | `contactName`, `email`, `phone`, `billingEmail`, `kvk`, `btw`, `address`/`shiftAddress`/`billingAddress`, `origin` (see below), **`notes`**, **`intel`**, `favorite_chef_ids`/`blocked_chef_ids` (chef-id arrays) | Yes (contact person) | Contact details, company details, segment, addresses, `origin`. **Exclude `notes` and `intel`** | Full (provided data) | `contactName`, `email`, `phone`, `billingEmail`, `notes` and `origin` are **emptied**; the company stays a client. From `intel` the name, address and number are taken out. **On chef erasure**, that chef's id is removed from every klant's `favorite_chef_ids`/`blocked_chef_ids` | No (the invoices themselves are held, see below) | While the company is a client | **`notes` and `intel` = private admin notes — exclude.** `kvk`/`btw` are company, not personal. `favorite/blocked_chef_ids` reference chefs — scrubbed when the chef is erased |
| **chef_availability** | `chefId`, `notes` (with a blocked date), `source` (set by the chef, by the office or by approved leave) | Indirect | Full (the chef's own calendar, with who set it) | Full | Erase | No | 1 year in the matrix; nothing deletes it yet | Low — single chef's own data |
| **shifts** | `location`, `city`, `onsiteContactName` and `onsiteContactPhone` (who to report to on the work floor; nothing fills them yet), `clientReference` (order number), `notes`, `chefVisibleNotes`, `clientVisibleNotes`, `cancelledReason`, `createdBy` (internal), `clientId` (links a klant) | Yes (contact on the work floor) | A client: the shifts of the company (times, role, city, number, status, order number). The contact on the work floor only when that is the person who asks; somebody who is only that contact gets those shifts. A chef sees their own shifts through `placements`. **Exclude `notes`** | Exclude (operational, not subject-provided) | Stays: it belongs to the company. The contact on the work floor is emptied on every shift that names the person; elsewhere the name, address and number are taken out | No | See the matrix | Medium — `notes` mixes scopes; a shift links a klant + many chefs |
| **chef_documents** | `filename`, `r2Key`, plus R2 **bytes** = CV / **id_document** / photo / certificate | Yes | Full to the chef: the list, and the files through links that work for about 7 days | Full (documents they uploaded) | **Erase all of them, with the files.** Also ID copies and other papers: no paper is held back | No | Until erased. Deleted in the app: 2 years later the worker removes row and file | High-sensitivity (ID docs) but **own data**. `id_document` is special-category-adjacent — handle carefully |
| **placements** | `notes`, `matchScore`, `declineReason`, `cancelReason`, `chefReturnSignal`, `chefId`+`shiftId` link, `proposedBy` (internal), `chefRateCents`, `changedFrom` (what the chef had said yes to, before the shift changed), `beforeDraft` (what stood there before the office made it a concept), `agreedClientRateCents`, `termsVersion` and when the client got the confirmation and the notice about lending | Indirect | Status, times, role, city, their own reason to decline or cancel and `changedFrom`. **Exclude `notes`/`matchScore`** (opinion of the office) | Exclude (internal matching) | Row stays without a name; `notes`, reasons, `matchScore`, `chefReturnSignal`, `changedFrom` and `beforeDraft` are emptied | No (the hours are held) | See the matrix | Medium — `notes` is internal; `matchScore` is a private judgement of the office → exclude |
| **recovery_intents** | `token` tied to userId | No (credentials) | Exclude | Exclude | Erase | No | Works 15 min, once; the row stays until erased | Security internals — never export |
| **integration_connections** | `configEncrypted` (provider creds), `lastError` | No (system) | Exclude | — | Stays (connections of the company) | No | Connection lifetime | Provider credentials — never export |
| **integration_outbox** | `payloadJson` jsonb = **client billing / payroll export bodies**, `entityId` | Yes (embedded) | **Exclude payloads** — derive the subject's facts from the canonical tables instead | Exclude | Erase, except messages about hours: there only the name, address and number are taken out | No | 90 days after it is finished | **High** — payloads carry client billing + chef payroll; never export raw |
| **integration_runs** | `createdBy` (internal), `notes` | No (ops) | Exclude (ops internals) | — | Stays (counts per run) | No | 1 year in the matrix; nothing deletes it yet | Low — operator/ops data |
| **external_refs** | `entityId` (chef/client/shift), `externalId`, `metaJson` | Indirect | Which system and which number | — | Erase, except the Payingit number when there are hours | **Yes** (that number) | 7 years for that number | Low — maps our id to the id at Payingit or the old system |
| **email_messages** | `toEmail`, `template`, `userId`, `entityId`, `error` | Yes | Template, status and date of mails to *them*; never other recipients | Exclude (transactional, not provided) | Row stays; the address, the id at the mail service and the error are emptied | No | See the matrix; nothing deletes it yet | **High** — holds recipient/thread routing; export only the subject's own messages |
| **email_events** | `payloadJson` jsonb = Resend webhook (recipient, bounce reason), links a message | Yes (embedded) | Exclude | Exclude | Row stays; `payloadJson` is emptied | No | 90 days in the matrix; nothing deletes it yet | **High** — raw provider event with recipient data; never export raw |
| **notifications** | `userId`, `title`, `body`, `actionUrl`, `entityId` | Yes | Their own messages in the bell | Exclude (system-generated, not provided) | Erase: their own, and those of others about them | No | 1 year | Low — scoped to one user, but `body` may name a counterparty → light redact |
| **contact_logs** | `actorUserId` (internal), `targetId` (chef/client), `note`, `outcome`, `channel` | Yes | A chef: channel, outcome and date. **Exclude `note`** (memory of the office) | Exclude (internal log) | A chef: erase. A client: the row stays, only the name, address and number are taken out | No | 2 years in the matrix; nothing deletes it yet | **High** — `note` is internal opinion about the subject; treat like admin notes |
| **shift_hours** | `chefNotes`, `clientNotes`, `adminNotes`, `unsignedReason` (why the office approved hours the client did not sign), rates, worked minutes, `clientSignedBy`/`adminApprovedBy` (internal), links chef+client+shift | Yes | **Redact** — chef gets their own hours (own notes, times, rate); strip `clientNotes`/`adminNotes`/`unsignedReason`, the klant's rate and signer identity; the package says so | Exclude (payroll evidence) | **RETAIN — core payroll administration** | **Yes (7y bewaarplicht)** | 7 years after the end of the financial year | **High** — the trust-chain backbone; mixes chef/klant/admin notes. Retain, redact on access |
| **profile_change_requests** | `chefId`, `currentValue`/`proposedValue` jsonb (e.g. name/email/rate), `reason`, `decidedBy` | Yes | Their own requests, with the answer (`decisionNotes`). Not who decided | Exclude (workflow) | Erase | No | See the matrix; nothing deletes it yet | Medium — values are the chef's own |
| **client_change_requests** | `clientId`, `currentValue`/`proposedValue` jsonb (companyName/kvk/btw/billing), `reason` | Yes (contact) | The requests of the company, with the answer. Not who decided | Exclude (workflow) | Requests about contact person, mail, phone and billing mail: the values, reason and notes are emptied. The rest stays with the company | No | See the matrix; nothing deletes it yet | Medium — mostly company data |
| **client_shift_change_requests** | `clientId`, `requestedBy`, `reason`, `proposedChange` jsonb, `shownCostPercent`/`shownCostCents` (the costs the client saw), `decisionNotes` | Yes (contact) | The requests of the company, with the costs that were shown and the answer. Not who decided | Exclude (workflow) | Stays with the company; only the name, address and number are taken out | No | See the matrix; nothing deletes it yet | Medium — links a shift (other people) |
| **shift_templates** | `notes`, `createdBy` (internal), `clientId` | Indirect | The fixed shifts of the company. **Exclude `notes`** | Exclude (operational) | Stays with the company; only the name, address and number are taken out | No | See the matrix; nothing deletes it yet | Low — a klant's own template; `createdBy` is internal |
| **shift_template_exceptions** | `reason`, `createdBy` (internal), links a template | Indirect | Exclude | Exclude | Stays with the company; only the name, address and number are taken out | No | See the matrix; nothing deletes it yet | Low — operational |
| **ratings** | `stars`, `tags`, `comment`, links **chef + klant**, `createdBy` | Yes (both subjects) | A **chef**: the average and the number of ratings, never the writer or the text. Ratings that a **klant** wrote are not in the package | Exclude (internal feedback) | `comment` and `tags` are emptied; the stars stay without a name | No | Operational / matching signal | **High** — a rating is one person's opinion *about another*. Author ↔ subject crosswise; never reveal the counterparty |
| **backup_runs** | — (ops metadata: checksums, file path) | No | Exclude (ops internals) | — | Stays | No | Ops window | None |
| **restore_drills** | — (ops metadata) | No | Exclude (ops internals) | — | Stays | No | Ops window | None |
| **notification_prefs** | `userId`, `prefs` jsonb | Indirect | Full to that user (their own opt-out settings) | Full (their preferences) | Erase | No | While account active | None — own settings |
| **consent_log** | `userId`, `documentKey`, `ip`, `userAgent`, `acceptedAt`: a row for every yes, and one when it is taken back | Yes | Full to the subject (proof of their own consent — append-only) | Full (their consent record) | **Stays as it is** (accountability art. 7(1)) | **Yes** (proof of consent) | See the matrix; nothing deletes it yet | Low — own consent. `ip`/`userAgent` are evidentiary, keep |
| **privacy_requests** | `requesterName`, `requesterEmail`, `requesterPhone`, `rawRequestText`, `identityNotes`, `decisionNotes`, `correctionScope` jsonb | Yes | Their own requests, with the answer (`decisionNotes`). **Exclude `identityNotes`** | Exclude (compliance record) | **Stays as it is** (proof that we honoured the right). Only the export package is deleted | **Yes** (compliance evidence) | 3 years after closure in the matrix; nothing deletes it yet | Medium — own request data |
| **privacy_request_messages** | `body` (correspondence), `direction`, `channel`, `createdBy` | Yes | The messages with the person; exclude `internal_note` rows | Exclude (compliance record) | **Stays as it is** (proof of communication) | **Yes** (compliance evidence) | As the request | Medium — `internal_note` rows are staff-only, never export |
| **data_processing_agreements** | `clientId`, `acceptedBy`, `version`, `fileUrl`, `fileChecksum` | Indirect | Version and date | Exclude (contractual record) | **Stays** (contract/accountability) | **Yes** (contractual) | 7 years in the matrix; nothing deletes it yet | Low — company-level contract; `acceptedBy` is the klant's own signer |
| **retention_policies** | — (config: entityType → interval) | No | Exclude (system config) | — | Stays (config) | No | System lifetime | None — see `retention-matrix.md` |
| **payroll_batches** | period, rates, totals (chef cost / client revenue / margin), `exportedBy`, `externalRef` | Yes (financial) | Exclude: only totals. Their own line is under `payroll_batch_lines` | Exclude (financial admin) | **RETAIN — payroll/invoicing administration** | **Yes (7y bewaarplicht)** | 7 years after the end of the financial year | **High** — batch aggregates all chefs/klanten; never export wholesale |
| **payroll_batch_lines** | `amountCents`, `clientAmountCents`, links hours, an expense claim or a correction (→ chef + klant) | Yes (financial) | **Redact** — chef gets only lines of their own hours, claims and corrections; strip `clientAmountCents` (klant-side margin) | Exclude (financial admin) | **RETAIN — payroll administration** | **Yes (7y bewaarplicht)** | 7 years after the end of the financial year | **High** — line carries both chef pay and client charge; expose only own side |
| **shift_hour_corrections** | `reason`, deltas (minutes/amounts), the new times, minutes, rates and surcharges (`new…`), `createdBy`/`approvedBy` (internal), links a `shiftHours` row | Yes (financial) | **Redact** — chef gets corrections to their own hours: kind, reason, minutes, times, own rate and own amounts; strip internal approver identity and everything on the client side | Exclude (financial admin) | **RETAIN — part of payroll administration** | **Yes (7y bewaarplicht)** | 7 years after the end of the financial year | **High** — financial correction record; retain, redact counterparty/internal fields |
| **placement_comments** | `body` (free-text), `authorUserId`, `authorKind`, `visibility`, links a placement (→ chef + klant) | Yes | What they wrote themselves, and for a chef also what was `chef_visible` at their shifts. **Never** `internal` comments | Exclude (operational) | Erase: what they wrote, and everything at the shifts of this chef | No | 2 years in the matrix; nothing deletes it yet | **High** — explicitly designed for multi-actor scoping. A comment may *name another person*. Honour `visibility` strictly; never leak `internal` |
| **client_contacts** | `name`, `email`, `phone`, `role` | Yes (contact person) | Their own row (found by mail address), never a colleague at the same klant | Full (their contact details) | Erase | No (contact directory) | While client active + window | Medium — a klant has *multiple* contacts; one contact's DSAR must not reveal colleagues |
| **chef_metrics_daily** | `chefId` + per-day aggregate measures (hours/pay/revenue/margin cents, completed shifts, rating sum/count, reliability rollups) | Indirect (derived — no name/contact/account data) | Own hours, pay and counts per day; no revenue, margin or ratings | Exclude (derived, not subject-provided) | Stays: only an id and numbers, no name. A *hard* delete of the chef takes it along | No (derived; mirrors the 7y-held hours it sums) | Tied to source / rolling analytics | Low — aggregates keyed by id, no direct PII |
| **client_metrics_daily** | `clientId` + per-day aggregates (shifts/slots/filled, spend/loonkost/margin cents, rating sum/count, approval-SLA) | Indirect (derived business aggregate) | **Exclude (derived)** — reproducible from source tables | Exclude (derived) | Stays: only an id and numbers, no name. A *hard* delete of the client takes it along | No (derived) | Tied to source / rolling analytics | Low — business aggregates, no direct PII |
| **ai_threads** | `userId`, `surface`, times | Yes | Own chats: portal and times | Exclude (not a file they gave us) | **Erase**: their own chats and every chat about them, also of the office. A chat goes as a whole | No | Office 90 days, portals 30 days after last use | Medium — a chat of the office is about others |
| **ai_thread_messages** | `content` (exactly what went to the supplier of the model, with the results of tools), `display` (what stood on the screen) | Yes | Own chats: only `display`. Chats of the office about somebody are not in the package; the package says they can be asked for | Exclude | **Erase** with the chat | No | Follows the chat | **High** — names, planning and money of chefs and clients can be in one chat. No tool reads a chat of somebody else |
| **ai_actions** | `input`, `preview` (the approval card, with names and addresses), `result`, `undo` (the old values, to put a change back; with `undoUntil` and `undoneAt`), `userId` | Yes | Own actions: card, answer and times | Exclude | Emptied: `input`, `preview`, `result`, `fingerprint`, `undo`. Also an action of somebody else, when its `undo` would put data of this person back. Who approved what and when **stays** | **Yes** (accountability) | Content follows the chat; `undo` goes at the latest when `undoUntil` is over; the row stays | **High** — an action of the office is about others |
| **ai_thread_subjects** | which chef or client a chat is about | Indirect | Exclude (used to find the chats on erasure) | Exclude | **Erase** with the chat | No | Follows the chat | Medium |
| **ai_prompt_snapshots** | — (the fixed instruction to the assistant) | No | Exclude | — | Stays | No | Lifetime of system | None |
| **ai_feedback** | `userId`, `question`, `answer`, `verdict` | Yes | Own reactions | Exclude | **Erase** | No | No term yet | Medium — question and answer can name others; those names are taken out on erasure of that person |
| **ai_memory_proposals**, and `business_settings` with the keys `owner_memory:<user>`, `owner_memory` and `owner_reminders` | `fact` (what the assistant suggested to remember); the lists of what it was asked to remember or remind of. The last two keys are shared lists, with the user on each line | Yes | The proposals for that person and their own list. Not the shared lists | Exclude | **Erase**: their own list, their own lines in the shared lists, and every proposal that names them | No | No term yet | Medium — a line can be about somebody else |
| **ai_facts** | What the office wants remembered: `statement`, `chefId`, `clientId`, `personalTo`; with who said it and who agreed (`saidBy`, `decidedBy`) and the dates. A rule between one chef and one client ("niet meer", "liever niet", "graag"), a fact about a chef or a client, or a preference of one person at the office | Yes | Kind and date. The words only of the person's own preferences | Exclude (internal) | **Erase**: everything about the person, their own preferences and every line that names them. A rule that counts for another chef stays; its text goes when it names the person | No | 1 year after it stops counting | **High** — opinion of the office. Before saving, a word list refuses health, pregnancy, faith, origin, politics, union, sexual life, criminal records, phone numbers, mail addresses, IBAN, BSN and passwords. A list does not know every wording, so whoever writes a line stays responsible for it |
| **dossier_notes** | `body`, `authorName`, `notedOn`, `source`: one note about one chef or one client | Yes | Source and dates. **Exclude `body`** (note of the office) | Exclude (internal) | **Erase**: the notes about the person and every note that names them. The name of the person as author is taken out | No | As long as the chef or client; no term yet | **High** — opinion of the office, treat like admin notes |
| **office_reminders** | `body`, `dueAt`: what somebody at the office wants to be reminded of | Yes | Own reminders in full | Exclude | **Erase**: their own. A name in the reminder of somebody else is taken out | No | 1 year after it was ticked off | Medium — a reminder can name a chef or client |
| **ai_conversations** | `messages` (older chats) | Yes | Own chats | Exclude | **Erase** | No | Nothing is written to it any more; the table can go when it is empty | As above |
| **ai_embeddings** (not in `schema.ts`; not filled any more) | `chunk_text` and its vector: notes, profile, CV text. Contact details, BSN, IBAN and dates of birth are taken out first, names stay | Yes | Exclude (a copy; the source is in the package or on the list of what is left out) | Exclude | **Erase**: everything that belongs to, comes from or names the person | No | Until the table is dropped; 30 days after it was replaced or the chef or client was deleted | **High** — notes of the office. See `../ai/rag-source-catalog.md` |

`origin` on applications, requests, chefs and clients says how somebody found us: the first page they opened, the site
before it, the name of the advert, and what they answered to "how did you find us". No visitor address and nothing about
the device. It is copied to the profile, so it stays when the request is cleaned up.

### The other tables

The same rules, in short. "Company" means: the row stays with the company, only the name, address and number of the
person are taken out.

| Table | What is in it | On erasure | In the package |
|-------|---------------|------------|----------------|
| **invoices**, **invoice_lines** | Invoices to the company: who it is addressed to, the order number, our own company details (`seller`), a note of the office and the reason of a dispute. The lines carry the name of the chef, the date and the time worked, also on a correction or a credit note. The PDF of a sent invoice is kept in storage (`invoices/<id>/<number>.pdf`) with the same names on it | **Stay as they are, 7 years**, the PDF too | A client: the invoices of the company, without the note and the dispute. A chef: name, date and minutes of their own lines |
| **invoice_payments** | What a client paid on an invoice, and when, with a note | **Stay as they are, 7 years** | A client: amount and date; not the note |
| **chef_invoices** | The chef's own invoices, with the file. `expectedCents` and `approvalReason` are of the office | **Stay 7 years** when sent in, approved, paid, in a payment run or linked to work. A draft or a rejected one is erased with its file | Their own, with the file; not what the office wrote with it |
| **chef_invoice_items** | Which hours, claim or correction an own invoice is for, with the amount | **Stay as they are, 7 years** | Amount and date |
| **chef_expense_claims** | Expenses, with the receipt | **Stay 7 years** when approved, paid outside the app, invoiced, in payroll or on an own invoice. The rest is erased with the receipt | Their own, with the receipt |
| **chef_vacation_requests** | Leave and holiday allowance | Holiday allowance that was approved **stays 7 years**; the rest is erased | Their own |
| **betaalbatch_regels** | Payments: name, amount and account number (encrypted) | **Stay as they are, 7 years** | Amount, description, name and date |
| **shift_hour_surcharges** | Surcharges on hours | **Stay as they are, 7 years** | A chef: label, minutes, percentage and own amount |
| **chef_field_values** | Answers to own questions of the office in the sign-up form | Erased | All answers, readable |
| **profile_suggestions** | What was read from a CV | Erased | Field, old and new value, source, status |
| **profile_data_requests** | When we asked for missing details, and at which address | Erased | Yes |
| **chef_client_history** | Shifts per client from the old system, with the old rating | Erased | Invites, minutes and source; not the rating |
| **chef_client_prefs**, **chef_events**, **shift_interests**, **shift_signals**, **shift_arrival_checks**, **shift_hour_reviews**, **reminder_sends** | What a chef chose, answered, reported or was reminded of around shifts | Erased | Yes, the main columns |
| **match_intel** | Notes of the office about a chef at a client | Erased | No; the package says so |
| **escalations** | Problems at a shift | Row stays; the reason and the solution are emptied | No; the package says so |
| **agenda_events** | Appointments of the office about a chef, with a title and notes | Erased. An appointment about a client: company | A chef: kind, times and status; not the title and notes |
| **inbound_messages** | Mails we received: sender, subject and the first part of the text | Erased | Subject, first part of the text, date |
| **client_documents** | Papers of the company | Company | Kind, file name and date |
| **reminder_rules** | Who gets which reminder | The address is taken out of the list | No |
| **user_settings**, **saved_searches**, **push_subscriptions**, **user_permissions**, **inbox_access**, **board_reactions** | What belongs to a login | Erased | Yes; of a push subscription only the device and the dates |
| **board_posts** | Messages on the notice board | Company | Their own messages |
| **dashboard_signal_state** | Signals the office clicked away | Erased when it is about the person | No |
| **privacy_erasure_tombstones** | A hash of the mail address and the old ids | **Stays**: proof, and so a backup does not bring the person back | No |

Without a person, so they stay: `forms`, `form_sections`, `form_fields`, `surcharge_rules`, `inboxes`, `betaalbatches`,
`legacy_client_totals`, `legacy_ops_months`, `board_post_images`.

Every name, mail address and phone number that is left in the text of one of these tables is taken out as well, except in
the rows that stay as they are. See "Erasure mechanics".

---

## Who can read it

The rights are in `src/lib/rbac/catalog.ts`. The super_admin has all of them. The owner has every right of the business.
The planner has the rights for chefs, shifts, planning, applications, templates, reminders and the notice board, and not
those for clients, hours, payroll, invoices and the figures (`cockpit.read`). One user can get a right extra or lose one
(`user_permissions`). A chef and a client have no rights in that list: they see what belongs to their own login. What the
assistant may show is in [role-permission-matrix.md](../ai/role-permission-matrix.md).

| Table | At the office, with this right | Chef | Client |
|-------|--------------------------------|------|--------|
| `chefs` | List, with photo, mail address or phone number, average rating and the labels of the office: `chefs.read`. Who plans (`roster.read`, `shifts.write`) also sees the phone number, the next birthday and from `intel` what the chef is best used for. The file, with notes, `intel` and tags: `chefs.write`. BSN, IBAN and ID number never stand whole on a screen. On the page of the chef the last characters: of the ID number with `chefs.write`, of BSN and IBAN with `payroll.write` as well, and otherwise only whether they are filled in. The IBAN is in the payment file (`payroll.pay`) | Own profile, without the notes of the office | Of a chef on their own shift: name, level, experience, kind of contract, and the photo when it was released for clients |
| `chef_documents` | `chefs.write`; every download is in the log | Own | Only a paper that is checked and released for clients, of a chef who is confirmed at one of their shifts |
| `chef_field_values` | On no screen | Own answers; of a sensitive one only that it is filled in | — |
| `chef_availability`, `profile_change_requests`, `profile_suggestions`, `profile_data_requests`, `chef_client_history`, `chef_events` | `chefs.write`; the planning screens use the calendar and the history to suggest chefs | Own calendar, requests and suggestions | — |
| `clients`, `client_contacts`, `client_documents`, `client_change_requests` | `clients.write`. Who plans (`shifts.write`) reads the name and address of the company | Of a shift of their own: company, address, and what the office released for chefs (arrival, parking, clothing, what to bring, house rules). After their yes also the name and phone number of the contact person | Own company, without `notes`, `intel` and the lists of chefs |
| `shifts`, `placements`, `shift_templates`, `shift_template_exceptions`, `client_shift_change_requests`, `shift_interests` | List and roster: `shifts.read`, `roster.read`. The page of a shift, with notes, score, reasons and rates: `shifts.write`. Templates: `templates.write` | Own shifts from the proposal on, with their own rate, what changed since they said yes, and the note meant for chefs | Own shifts, with the chefs who were proposed and why. Not a concept, the rate of the chef, or a note of the office |
| `placement_comments` | `shifts.write`; in the history of a shift on the dashboard `cockpit.read` | `chef_visible` at their own shifts | `client_visible` at their own shifts |
| `match_intel`, `contact_logs`, `escalations`, `shift_signals`, `shift_arrival_checks`, `chef_client_prefs`, `shift_hour_reviews` | `shifts.write` for the shift, `chefs.write` for the file of the chef, `cockpit.read` for the dashboard, the reports and a dispute | Own answers and reports, not what the office wrote | — |
| `ratings` | `chefs.write`; in the figures `cockpit.read` | Own average, from five ratings on | What they gave themselves |
| `ai_facts` | A rule: `shifts.read` or `shifts.write`. A fact about a chef: `chefs.read`, about a client: `clients.read`. A preference, and a proposal of the assistant: only the person it is for. On the pages of a chef and a client and on "Wat ik weet" | Never, also not that there is a rule | Never, also not that there is a rule |
| `dossier_notes` | On no screen yet: the file of a chef and a client still shows `notes` | Never | Never |
| `shift_hours`, `shift_hour_corrections`, `shift_hour_surcharges` | List: `hours.read`. The page, with all notes: `hours.approve` | Own hours and rate, with the reason when hours came back | Hours of their own shifts, with the name and the remark of the chef, the amount for the company and their own remark |
| `payroll_batches`, `payroll_batch_lines`, `betaalbatches`, `betaalbatch_regels` | `payroll.read`; the files for payroll and for the bank: `payroll.export` and `payroll.pay` | What was paid to them | — |
| `chef_invoices`, `chef_invoice_items`, `chef_expense_claims`, `chef_vacation_requests` | `cockpit.read`, with the files. Leave without money also `chefs.write` | Own, without what the office wrote for itself | — |
| `invoices`, `invoice_lines`, `invoice_payments` | `invoices.read`, with the PDF | — | Own invoices once they are sent, without the notes; the lines, payments and PDF with `CLIENT_INVOICE_DETAILS_ENABLED` |
| `data_processing_agreements`, `consent_log` | On no screen; in the package of a privacy request | On the privacy page: the day of their own agreement, or of taking it back | The same |
| `chef_submissions`, `client_submissions` | `inbox.triage` | — | Own requests from the portal |
| `inbound_messages` | `clients.read` for the page with mails, `planning.read` for the planning page; and then only the mail to an address the user may see (`inbox_access`) | — | — |
| `agenda_events`, `dashboard_signal_state` | `cockpit.read` | — | — |
| `chef_metrics_daily`, `client_metrics_daily`, `legacy_client_totals` | `cockpit.read`; the figures of one chef also on their file (`chefs.write`) and in the roster, of one client on theirs (`clients.write`) | Own hours and pay | — |
| `ai_threads`, `ai_thread_messages`, `ai_thread_subjects`, `ai_actions`, `ai_feedback`, `ai_memory_proposals`, `ai_conversations` | Only the person who has the chat. The super_admin sees how many reactions were good or bad; the assistant can show the last questions and answers with a thumb down (`cockpit.read`) | Own chat | Own chat |
| `ai_embeddings` (nothing reads it any more), and `owner_memory`, `owner_memory:<user>` and `owner_reminders` in `business_settings` | On no screen: the assistant reads them | — | — |
| `notifications`, `notification_prefs`, `user_settings`, `saved_searches`, `push_subscriptions`, `office_reminders` | Only the person themselves. `office_reminders` stands on no screen yet | Own | Own |
| `board_posts`, `board_reactions` | `board.write` | Messages for chefs | — |
| `users`, `user_roles`, `user_permissions` | `users.read`; employees also `team.read` | Own account | Own account |
| `reminder_rules`, `reminder_sends` | The rules: `reminders.write`. What was sent stands on no screen | — | — |
| `notification_routes`, `inboxes`, `inbox_access` | `notifications.routes` and `system.write` | — | — |
| `privacy_requests`, `privacy_request_messages`, `privacy_erasure_tombstones` | `privacy.read`; the package itself `privacy.export` | On no screen; own requests and messages are in the package | The same |
| `audit_log`, `error_log`, `webhooks_received`, `integration_outbox`, `external_refs`, `email_messages`, `email_events` | `audit.read`, `errors.read`, `webhooks.read`, `integrations.read` and `system.read`: only the super_admin. The file of a chef shows who did what and when, never the values (`chefs.write`). The page to change a shift says after saving what changed (`shifts.write`). The Payingit number stands in the payroll file (`payroll.export`) | — | — |
| `auth_accounts`, `auth_sessions`, `auth_verification_tokens`, `user_recovery_codes`, `recovery_intents`, `rate_limits`, `integration_connections` | Nobody | Nobody | Nobody |

The phone of a chef keeps a copy of the pages of their own shifts that they opened, for a kitchen without a signal
(`public/sw.js`). The contact person of the client is on it, pay is not. After 7 days it is not shown any more. It is
emptied when the chef logs out, or when the login no longer works.

A calendar link (`calendar.ics?token=…` for a chef, a client and the office) needs no login: who has the link can read
it. The app that reads it, for example of Google, Apple or Microsoft, keeps its own copy, also of what is changed later.
So it holds little: the time, the work, the company and the place. The contact person of a client, with the phone number,
stands in the calendar of a chef, and the name of a chef in that of a client, only after a yes and while the shift stands. The text about arriving
never does, and the calendar of the office names no chef. A new link closes the old one, and a login that is
switched off closes it too. The mails with the week, to a chef and to a client, carry such a calendar as a file.

---

## Redaction rules (apply to every export)

1. **Never export raw email/webhook payloads.** `webhooks_received.payload`, `integration_outbox.payloadJson`,
   `email_events.payloadJson`, and `chef_submissions.rawPayload` / `client_submissions.rawPayload` are
   provider-shaped blobs that carry third-party data and routing internals. Derive the subject's facts from
   the canonical tables (chefs/clients/shift_hours/etc.) and export those instead.
2. **Never export private admin notes.** `chefs.notes` and `clients.notes` are what the office knows about them
   (subjective opinions, commercial judgement). Likewise `intel` and the tags of the office, `placements.notes` +
   `matchScore`, `contact_logs.note`, the text in `dossier_notes` and `ai_facts` (except own preferences),
   `shift_hours.unsignedReason`, `chef_invoices.approvalReason`, the note and dispute on an invoice,
   `placement_comments` with `visibility='internal'`, and `identityNotes`. These are internal-only and must be
   stripped from any art. 15 access package. The package says that they were left out. An answer the subject
   already received (`decisionNotes` on a request, `rejectionReason` on a document) is included.
3. **Never export security/audit internals.** `passwordHash`, `totpSecretEncrypted`, `calendarTokenSecret`,
   `auth_accounts` tokens, `user_recovery_codes`, `recovery_intents`, `rate_limits`, `integration_connections.configEncrypted`.
   These are credentials/defences, not personal data the subject is entitled to receive.
4. **For linked/relationship rows, include own context only and redact unrelated people.**
   - `audit_log` → left out, and the package says so.
   - `placement_comments` → filter by `visibility` to what the subject may see; never reveal other actors' internal scope.
   - `email_messages` → only rows where `toEmail` = the subject's address; never expose other recipients.
   - `integration_outbox` → never the raw payload (holds client billing).
   - `ratings` → a chef gets the average and the number, never a single rating, its writer or its text.
   - `payroll_batch_lines` / `shift_hours` / `shift_hour_corrections` → expose only the requester's own pay side; strip the klant-charge/margin columns and internal approver identities.
   - `shifts` → the contact on the work floor only when that is the requester; another contact of the same klant is somebody else.
   - `client_contacts` → one contact's DSAR returns *their* row only; redact colleagues at the same klant.
5. **Special-category caution.** `chef_documents` of `type='id_document'` (passport/ID) is highly sensitive.
   It IS the chef's own data and is exportable to them via presigned URL, but log access and apply
   identity-verification gates before release.
6. **Legal hold trumps erasure.** These rows stay on an art. 17 request, until 31 December of the seventh year after
   the financial year:
   - `shift_hours`, `shift_hour_corrections`, `shift_hour_surcharges`;
   - `payroll_batch_lines`, `betaalbatch_regels`, `invoices`, `invoice_lines`, `invoice_payments`, with the PDF of each invoice;
   - own `chef_invoices` that were sent in, approved or paid, that are in a payment run or linked to work, and
     `chef_invoice_items`;
   - `chef_expense_claims` that were approved, paid outside the app, invoiced, in payroll or on an own invoice, with the receipt;
   - holiday allowance that was approved (`chef_vacation_requests`);
   - the Payingit number in `external_refs` and on `chefs`, when there are hours.

   Nothing else is held for the tax rules: the BSN, IBAN and ID number on the profile and all papers of a chef go. The
   preview shows what stays, with the reason and the end date. After the erasure the request says what stayed, and the
   tombstone also until when. The person gets no mail about it: the office tells them.

## Erasure mechanics

- **Who it is about.** `resolveSubject` looks for the account, the mail address, every chef profile and client
  with that account or address, contact persons, applications and the form a profile was made from (with the older
  address on it). One person can have several of each. The screen says how many were found, and under which names.
- **Order.** Files first, then everything in the database in one transaction: all or nothing. Running it again is
  harmless and finishes what was left.
- **Rows.** Per table in the register: deleted, emptied (`chefs`, `users`, submissions: the row stays without a
  person, because hours and payments point to it), or kept with the reason.
- **Text of others.** After that the full name, mail address and phone number of the person are replaced by `***` in
  every other text and JSON column. A first name alone is not recognised. A name that is also (part of) the name
  of somebody else or of a company is left alone, and the screen says so. The office has to look at those notes itself.
- **Files.** Papers, unsent own invoices, receipts that were not approved, export packages, and everything else in the
  folder of the chef, except what stays. The PDFs of invoices to clients stay. A file that cannot be deleted keeps its
  row (`r2_key`), the request stays open and the handler gets a message. "Opnieuw proberen" on the request finishes it;
  until then nobody can close it by hand. There is no automatic second try yet. The same goes for a file that came in
  while the erasure was running.
- **Reports of the assistant.** The PDFs about the chefs name every chef, so an erasure of a chef deletes them all; a new
  one is made in a minute. The other reports hold no names of persons. Every report goes after 2 days
  ([retention-matrix.md](retention-matrix.md)).
- **What is saved at the same moment.** The erasure first locks the chef, the client and the login. Whoever is saving
  something about them is done first, and that goes along. Whoever comes after it waits until the person is erased.
- **The old search index.** Nothing fills or reads it any more. Rows of `ai_embeddings` about the person, or that mention them, are deleted.
- **The vectors on the row itself.** `chefs`, `clients` and `shifts` have the columns `embedding`, `embedded_text_hash`
  and `embedded_at`, made by hand and not in `schema.ts`. They are emptied for the person, for the shifts of their
  company, and for every row that mentions them. Nothing fills them again.
- **What the office remembers.** A rule that counts between another chef and a client stays, because without it that chef
  would be sent there again; when its text names the person, the text becomes "Verwijderd op verzoek". From the shared lists
  `owner_memory` and `owner_reminders` the lines of the person themselves go.
- **A change that can be put back** (`ai_actions.undo`) loses its old values when they belong to this person, also when a
  colleague made the change.
- **Chats with the assistant.** A chat is never changed, so a chat about the person is deleted as a whole, also when a
  colleague had it. It is found through `ai_thread_subjects` and through the name, address or number in the text.
- **Outside this app.** An erasure works in our own database and file storage and calls nobody else. What Payingit, the
  mail service, the WhatsApp service or the supplier of the assistant already has, stays there. The office has to ask for that itself.
- **Kept as they are:** hours, corrections, surcharges, payroll lines, payments, invoices with their PDF and what was paid
  on them, own invoices that were sent in and the work they are for, expenses that were approved or paid, and approved
  holiday allowance (7 years); proof of consent, the privacy request itself and its messages, the signed agreement of a
  company.
- The **derived KPI snapshots** (`chef_metrics_daily`, `client_metrics_daily`, KPI-1) have an
  `ON DELETE CASCADE` FK to `chefs`/`clients`, so a *hard* delete removes them. Because erasure of a
  chef/client is normally an **anonymise-in-place** (the row keeps its id, PII nulled), the snapshot rows
  persist — which is harmless: they hold **no direct PII** (an id plus additive counts/cents) and merely
  mirror the FINAL `shift_hours` that are already retained 7 years under the payroll hold. They are fully
  re-derivable by `workers/metrics-snapshot.ts --backfill`, so they are never a primary record.
- The **`privacy_erasure_tombstones`** table records a hashed,
  non-reversible marker (HMAC of the lower-cased email via `RATE_LIMIT_HASH_SECRET`) of each erased
  subject so a re-submission of the same source data is not silently re-imported (`findTombstoneByEmail`),
  to prove the erasure happened (`retained_entities_summary`), and to survive backup restore
  (`scripts/replay-erasure-tombstones.ts`). The erasure scope is also written to
  `privacy_requests.decisionNotes`.
- Erasure + export are implemented in `src/lib/domain/privacy-{register,subject,erasure,export,files}.ts` and
  covered by `tests/db/privacy-erasure.test.ts`, which puts a chef, a contact person and somebody else in every
  table and looks at what is left.

## Data from the onboarding forms (chefs + form-builder)

The onboarding of a chef fills these columns of `chefs`, and the table `chef_field_values`:

- **Encrypted at rest (AES-256-GCM, `PII_ENCRYPTION_KEY`, `src/lib/crypto.ts`):** `bsn_encrypted`,
  `iban_encrypted`, `id_number_encrypted`. Never plaintext in the DB, never logged, never sent back whole to
  a screen (the form of the chef only says that something is filled in). Decrypted ONLY for (a) the subject's own DSAR
  export, (b) the account number in a payment run and (c) the form of the office on the page of the chef, which shows the
  last characters and compares a number that is typed.
- **Plaintext PII columns:** name parts (`first_name`/`infix`/`surname`/`initials`), `date_of_birth`, `gender`,
  `nationality`, `place_of_residence`, `country`, `id_type`, `id_expires_at`, `bank_account_holder_name`,
  `loonheffingskorting`, `stipp_participated`, `stipp_months`, `worked_for_client_last_6mo`, `own_transport`,
  `bio`, `likes_most`, `recent_venues`.
- **`chef_field_values`** — planner-added custom questions. Per-field `is_sensitive` ⇒ `value_text` is encrypted.
- **`chef_documents` types:** `bsn_registration`, `id_copy_front`, `id_copy_back`, `bank_card`, `photo`, `cv`. Internal by default (`client_visible=false`); access only via short-lived presigned URLs.

**Erasure**: every column of `chefs` in `schema.ts` that may be empty is emptied, so a column that is added there later
goes along by itself. `chef_field_values` and `chef_documents` are deleted, with the files.

**Export**: the subject's own onboarding fields are included in `personal-data.json` —
the three encrypted fields are **decrypted** for the subject (art. 20), custom EAV answers included (sensitive
ones decrypted), documents as a presigned manifest only. BSN/IBAN/ID numbers are NEVER exported to a third party.

**Consent** (`src/lib/consent.ts`): Stage-2 submit records both `gegevensgebruik_chef_v1` and
`verwerking_bijzondere_gegevens_chef_v1` (special-category processing). Taking it back on the privacy page adds a row
with the same key and `:ingetrokken` behind it, and gives the office a privacy request.

**Retention:** there is no term of its own for these fields. They stay as long as the profile, and an erasure empties
them, also the BSN and IBAN of a chef who worked. What stays for payroll is under redaction rule 6.
