# Workflow: Privacy request (inzage / correctie / verwijdering / export)

> The flow: [`WORKFLOW.md`](../../../WORKFLOW.md), §1.15.

## Purpose

Under the AVG, every person has rights:
- **Inzage** (right of access) — what data do you hold on me?
- **Correctie** (right to rectification) — correct inaccurate data.
- **Verwijdering** (right to erasure / "right to be forgotten") — delete my data.
- **Overdraagbaarheid** (right to data portability / export) — give me my data in a portable format.

A request has to be answered within 30 days. Only a `super_admin` handles requests; the owner and the
planner cannot open them. The assistant can say which requests there are, and nothing more.

---

## Actors

- **The person** (chef, contact person of a klant, or somebody without an account) — asks.
- **`super_admin`** — checks who is asking, answers, corrects, exports or erases.
- **System** — mails, audit, and the list of requests that are over time.

---

## Where it lives

| What | Where |
|---|---|
| Request from a portal | `/chef/privacy`, `/client/privacy` → `createPrivacyRequest`. Logged in counts as identity checked. |
| Request by mail, phone, WhatsApp or letter | `/admin/system/privacy-requests/new`. Identity still has to be checked. |
| Handling | `/admin/system/privacy-requests` and `/admin/system/privacy-requests/[id]` |
| Lifecycle and correction | `src/lib/domain/privacy.ts` |
| Who the request is about, and the tombstone hash | `src/lib/domain/privacy-subject.ts` |
| What we hold per table, what goes and what stays | `src/lib/domain/privacy-register.ts` |
| Export package | `src/lib/domain/privacy-export.ts` |
| Erasure | `src/lib/domain/privacy-erasure.ts` |
| Tables | `privacy_requests`, `privacy_request_messages`, `privacy_erasure_tombstones`, `email_messages`, `audit_log` |

---

## Request types

| Type | Dutch label | What happens |
|---|---|---|
| `access` / `export` | Inzage / Export | The same package: a readable summary and a machine-readable file. |
| `correction` | Correctie | One field of the profile, with the old and the new value in the audit log. A chef: name, mail, phone, city or specialities. A client: company name, contact person, mail, phone, mail for invoices, KvK or btw number. It closes the request, so two fields are two requests. |
| `deletion` | Verwijdering | Everything goes or is emptied, except what the law makes us keep. |
| `other` | Overig | By hand, with correspondence and a decision. Somebody who takes back the agreement on the page Privacy makes one of these by itself. |

## Human status labels

| Backend | Dutch label |
|---|---|
| `pending` | "nieuw" |
| `in_progress` | "in behandeling" |
| `fulfilled` | "afgehandeld" |
| `partially_fulfilled` | "deels afgehandeld" (something is kept by law) |
| `rejected` | "afgewezen" |
| `withdrawn` | "ingetrokken" |

---

## The steps

0. **Claim** — `claimPrivacyRequest`: `pending` → `in_progress`.
1. **Identity** — `setIdentityVerification` (status, method, notes). Export and erasure are **blocked** until
   `identity_status` is `verified`.
2. **Correspondence** — `logRequestMessage` (inbound / outbound / internal_note). Internal notes are never exported.
3. **By type**, always with a preview first:
   - **Export (art. 15/20)**: `previewUserDataExport` → `buildUserDataExport` (zip of `README.html` +
     `personal-data.json` + `documents-manifest.json` + `retained-data-explanation.md`) → `createExportDownloadLink`
     (made on demand, valid about 7 days). The package holds named columns only (`docs/privacy/pii-inventory.md`):
     own data, no other people, no raw payloads, office notes, credentials or audit log, ratings as an average.
   - **Correction (art. 16)**: `previewCorrection` → `applyCorrection`. Closes the request and mails the person.
   - **Erasure (art. 17)**: `previewUserErasure` (wat weg gaat, wat blijft en waarom, waarschuwingen) →
     `eraseUserData`, behind the identity check, a checkbox and typing `VERWIJDER <NAAM>`. Files go first, then the
     whole database in one transaction, with a **tombstone** as proof and to recognise the person when a form or a
     backup brings them back. A file that could not be deleted keeps the request open: run it again. Otherwise the
     request closes by itself, `partially_fulfilled` when something is kept by law. The person gets **no** mail:
     the office tells them.
4. **Decide** — `decidePrivacyRequest` (fulfilled / partially_fulfilled / rejected) and a mail to the person.
   `extendSla` (reason and a mail, never silent) and `withdrawRequest` are here too. Once an erasure has started,
   only the erasure itself can close the request.

### Somebody takes back the agreement

On `/chef/privacy` or `/client/privacy`, and only the person. The agreement ends at once and a request of type `other`
comes in, so the office looks at what has to stop. Shifts, hours and invoices stay as they are. With
`AVG_CONSENT_ENFORCED` the portal stays closed until the person agrees again. Code: `src/lib/domain/consent-withdrawal.ts`.

### What the law makes us keep

`legalHolds()` in `privacy-register.ts` is the one place that says what is kept by law, how many rows and until when:
hours with their corrections and surcharges, payroll and payment lines, invoices, own invoices that were sent in, approved
expenses and holiday allowance, and the Payingit number of a chef with hours (7 years). It feeds the erasure preview, the
decision and the text in the export package. The BSN, the IBAN and the papers of a chef are not on that list: they go. The AI must NEVER claim that all data is erased
when something of this is there.

---

## AI can read

`privacy.list_requests`, for somebody with the right `privacy.read` (only `super_admin`): type, status, who asked,
whether the identity is checked, and the deadline with a mark when it has passed. Never the text of the request. The
assistants of chefs and klanten do not have this tool.

"3 verzoeken open; het oudste moet uiterlijk 31 mei zijn beantwoord."

## AI can draft

- For anybody: what each type of request means and which one fits.
- For `super_admin`: a letter with the package, a rejection with the reason, a message about an extension, and the
  categories of data in `docs/privacy/pii-inventory.md`.

## AI can execute

Nothing. There is no tool to file, claim, decide, correct, export or erase. The AI points to the page:
`/chef/privacy` or `/client/privacy` for the person, `/admin/system/privacy-requests` for the office.

---

## AI must never do

- **Say that an identity is fine.** Somebody who wants to wipe a chef that is not them is a real risk; a
  super_admin checks it.
- **Show the package or the text of a request to somebody else.** That is between the person and the super_admin.
- **Be loose about the deadline.** 30 days is 30 days, not "around a month".
- **Promise complete deletion.** Hours, payroll and invoices are kept 7 years. An erasure works only in this app: what is
  in Payingit, in a mailbox or already went to the supplier of the assistant, is outside it. The answer to the person
  must say so.

---

## Audit keys

`privacy.request_created` · `privacy.request_claimed` · `privacy.identity_verified` · `privacy.message_logged` ·
`privacy.request_extended` · `privacy.request_withdrawn` · `privacy.export_generated` ·
`privacy.export_download_link_created` · `privacy.correction_applied` · `privacy.erasure_executed` ·
`privacy.erasure_partial` · `privacy.erasure_replayed` (after a restored backup) · `privacy.fulfilled` ·
`privacy.rejected` · `privacy.consent_withdrawn`

What the AI reads is logged as `ai.tool_invoked` / `ai.tool_completed` with the name of the tool.

## Notifications

| Event | To | Mail |
|---|---|---|
| Request comes in | who is set for `privacy_request` on `/admin/system/notifications` | `PrivacyRequestReceivedAdminEmail` |
| Decision or correction | the person | `PrivacyRequestOutcomeEmail` |
| Extension | the person | `PrivacyRequestExtensionEmail` |
| Somebody who was erased sends in a form again | who is set for `privacy_request`; in the app when that mail does not leave | `ErasedResubmissionAdminNotice` |
| Files left after an erasure | the super_admin who ran it, in the app | — |
| Over time | on the list with requests, and on the system dashboard | — |

---

## Edge cases

- **Somebody asks twice**: both requests are kept. Handle one and withdraw the other.
- **One person, several profiles or accounts**: all of them belong to the request. The preview says how many, so stop
  when that is not right.
- **Erasure while shifts are coming up or hours are not paid out yet**: the preview warns. Arrange a replacement and
  the payment first: afterwards there is no name, bank account or BSN any more.
- **The contact person of a klant**: the company stays a klant, without that person. Fill in a new contact person.
- **A name that others have too**: it stays in notes and messages, and the preview says so. Look those up by hand.
- **Somebody who was erased signs up again**: the submission stands apart in the inbox. Look first whether it is a new chef
  or klant before anybody stores data.
- **NL/EU only.**

---

## Example user commands

### Chef / klant

- "Welke gegevens hebben jullie over mij?" → "Dat kun je officieel opvragen op de pagina Privacy. Je krijgt dan
  uiterlijk binnen 30 dagen een overzicht."
- "Verwijder al mijn data" → "Dat vraag je aan op de pagina Privacy. Je gewerkte uren en de facturen moeten we van de
  wet 7 jaar bewaren; de rest wordt gewist."

### super_admin

- "Welke privacyverzoeken zijn open?" → list with the deadline per request.
- "Help me met een brief bij verzoek X" → a draft; the super_admin sends it.
- "Handel verzoek X af" → "Dat kan ik niet. Open het verzoek bij Privacyverzoeken."

---

## Expected AI answer style

- **Give the real deadline**, with the date.
- **Explain before pointing to a form**: what the request does and what stays.
- **Never minimise or exaggerate an erasure**: say what goes, what stays and for how long.
- **For super_admin**: always the days left, or that it is over time.
