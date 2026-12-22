# Workflow: Client shift change / cancel request (post-conversion)

> Maps to [`../../WORKFLOW.md`](../../../WORKFLOW.md) **Part 2** (klant-side). Ships with PR-KLANT-2 (`migration 0022_client_change_cancel.sql`).

## Purpose

Once a klant request has become a real `shifts` row — possibly with a proposed, accepted, or confirmed chef — the klant can no longer simply retract it. But they must never be trapped: they can always **request** a change (different date/time, headcount, role) or **request** a cancellation. The request goes to Chef & Serve, who decides; a confirmed chef's shift is never silently dropped.

The model is deliberately a *request*, not a self-service mutation: cancelling a confirmed shift has a chef on the other side and contractual/relationship consequences. Chef & Serve mediates.

---

## Actors

- **Klant** — files a change or cancel request from `/client/shifts/[shiftId]` (the hub).
- **Admin (`inbox.triage`)** — decides the request in `/admin/business/inbox`: `approved` or `rejected`, with optional decision notes the klant reads.
- **System** — emails the admin routable group on file; emails the klant the outcome on decision; on an approved cancellation it cancels the shift and tells the chefs.

---

## Source tables

- `client_shift_change_requests` — the request record: `shift_id`, `client_id`, `requested_by`, `kind` enum (`change`/`cancel`), `reason` (required), `proposed_change jsonb` (e.g. `{ "startsAt": "...", "endsAt": "..." }`), `status` enum (`pending`/`in_progress`/`approved`/`rejected`), `decided_by`, `decision_notes`.
- `shifts` / `placements` — context. Only an approved cancellation changes them, in the same transaction as the decision.
- `notifications`, `email_messages`, `email_events`.
- `audit_log`.

**Constraint:** a partial unique index `client_shift_change_open_unique ON (shift_id, kind) WHERE status IN ('pending','in_progress')` enforces **one open request per shift per kind**.

---

## Human status labels

`client_shift_change_requests.status`:

| Backend | Dutch label |
|---|---|
| `pending` | "Aangevraagd" |
| `in_progress` | "In behandeling" |
| `approved`, cancellation | "Geannuleerd" (the mail says "Annulering doorgevoerd") |
| `approved`, change | "Akkoord, wij passen het aan" |
| `rejected` | "Niet doorgevoerd" |

The hub renders an open request inline (label + filed-at) so the klant sees their request is being handled.

---

## Allowed transitions

| From | To | Actor | Preconditions | Tool / action |
|---|---|---|---|---|
| (no row) | `pending` | klant (own) | shift belongs to caller's client; shift not cancelled and not begun; no open request of same `kind` for this shift; reason ≥ 5 chars | `requestShiftChangeAction` → `createShiftChangeRequest()` |
| `pending`/`in_progress` | `approved` | admin (`inbox.triage`) | a cancellation: the shift has not begun yet | `decideShiftRequest` → `decideShiftChangeRequest()` |
| `pending`/`in_progress` | `rejected` | admin (`inbox.triage`) | — | `decideShiftRequest` → `decideShiftChangeRequest()` |

When an admin **approves a cancel request**, the shift and its live placements are cancelled in the same transaction (`cancelShiftAndPlacements()`, audit `shifts.cancelled`). Chefs who were asked, accepted or confirmed get a mail and a bell; a chef who was only asked gets a neutral text without the reason.

When an admin **approves a change request**, nothing on the shift changes. It means "akkoord": the klant reads "Akkoord met uw wijziging, wij passen het aan", and the office then does it by hand, after agreeing it with the chef.

---

## AI can read

Through `client_request.list` + the proposed `ai_client_request_queue_view`:

- The klant's own open + historical change/cancel requests for their shifts (`humanStatus`, `nextStep`, `canRequestChange`).
- Whether an open request already exists for a given (shift, kind) — so the AI doesn't offer a duplicate.
- For admin: the queue of pending/in-progress requests.

Cites `client_shift_change_requests.id`.

---

## AI can draft

- The `reason` text for a change or cancel request.
- A structured `proposed_change` payload for a change request (e.g. new start/end time, new headcount, new role).
- For admin: draft `decision_notes`.

---

## AI can execute only after explicit human confirmation

- **`shift.draft_change_request`** / **`shift.draft_cancel_request`** are draft-only (see [`../tool-contracts/client-request-tools.md`](../tool-contracts/client-request-tools.md)).
- **Filing the request** — klant clicks "Verzoek versturen" / "Annuleringsverzoek versturen" after the AI drafts. Audit: `ai.client_request.submit_shift_change`.

The act of filing is the klant's click; the AI prepares the modal contents.

---

## AI must never do

- **Cancel a confirmed shift autonomously.** This is a hard rule (`ai-safety-rules.md`). The AI may draft a *cancel request*; the shift is only cancelled when an admin approves it. The AI never flips a `placement` to `cancelled`.
- **File a duplicate open request** of the same kind for a shift. It surfaces the existing one instead.
- **Mutate `shifts`/`placements` directly** from this flow. Filing a request is a message to Chef & Serve, not a state change.
- **Say that an approved change is done.** "Akkoord, wij passen het aan" is right; the shift stays as it is until the office changes it.
- **Promise an outcome.** "Je shift wordt geannuleerd" is wrong; "Chef & Serve neemt direct contact op" is right.
- **Skip the reason.** A change/cancel request requires a reason (≥ 5 chars).

---

## Audit keys

System:

- `client_shift_change.change_requested` / `client_shift_change.cancel_requested`
- `client_shift_change.approved`
- `client_shift_change.rejected`
- `shifts.cancelled` (next to `.approved`, when an admin approves a cancel request)

AI-assisted:

- `ai.client_request.submit_shift_change` (paired with `client_shift_change.change_requested` / `.cancel_requested`)

---

## Notifications

The office mail uses the `client_portal_request` routing event, the klant mail the `client_shift_change_requested` key:

| Event | In-app type | Email template | Recipients via |
|---|---|---|---|
| Klant files change/cancel request | — (mail only, links to `/admin/business/inbox`) | `ClientChangeRequestAdminEmail` | `recipientsFor('client_portal_request')` |
| Admin decides | `client_shift_change_decided` to klant | `ClientChangeRequestOutcomeKlantEmail` | `recipientsForClient(clientId, 'client_shift_change_requested')` |
| Cancel approved | `shift_cancelled` to every chef who was asked, accepted or confirmed | `ShiftCancelledByAdminChefInline` (inline) | `chefs.email` |

---

## Edge cases

- **Duplicate request**: the unique index (or a pre-check) blocks a second open request of the same kind. Modal shows "Je hebt al een wijzigingsverzoek openstaan voor deze shift." The hub then shows the existing open request inline. AI surfaces it, never offers to refile.
- **Request on a cancelled shift, or one that has begun**: refused (error `closed`). For a cancelled shift the AI redirects to filing a fresh request (global action); for one that has begun, to phoning the office.
- **Cancel request still open when the shift begins**: it can no longer be approved (error `started`); the office calls the klant and rejects it.
- **Cancel request on a confirmed shift with a chef**: allowed to *request*; approving it cancels the shift and tells the chef. AI emphasises Chef & Serve will reach out.
- **Klant files change, then wants to cancel instead**: `change` and `cancel` are different kinds, so both can be open simultaneously (the unique index is per-kind). AI clarifies which kind to file.
- **`proposed_change` malformed**: server validates the jsonb shape; AI drafts a well-formed payload (start/end ISO timestamps, integer headcount).

---

## Example user commands

### Klant (own)

- "Kan de vrijdag-shift een uur later beginnen?" → AI drafts a `change` request with `proposed_change={startsAt: ...}` + reason, asks the klant to click "Verzoek versturen".
- "Ik moet de shift van zaterdag annuleren." → AI drafts a `cancel` request with reason, warns that Chef & Serve will contact them (a chef may be confirmed), asks for the click.
- "Heb ik al een wijziging aangevraagd voor deze shift?" → AI checks for an open request and reports its status.

### Admin

- "Welke wijzigings-/annuleringsverzoeken liggen open?" → AI lists `pending`/`in_progress`, oldest first.

---

## Expected AI answer style

- **Frame as a request**, never a guaranteed outcome.
- **Require + draft a reason**; for changes, a concrete `proposed_change`.
- **Surface an existing open request** rather than duplicating.
- **Cite**: "Bron: verzoek `csc #abc-123`, status 'In behandeling'."
- **For confirmed shifts**, explicitly note a chef is involved and Chef & Serve mediates.
