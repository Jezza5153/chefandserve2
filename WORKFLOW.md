# Chef & Serve — WORKFLOW.md

> Process map. Every workflow, every API endpoint, every server action, every email, every cron — all in one place so we don't forget to link something later.
> Updated whenever a wiring changes (new action / new email / new outbox event / new cron).

**Companion to:** `MEMORY.md` (state) · `FEATURES.md` (what the system can do) · `AI.md` (the AI layer) · `docs/STATE.generated.md` (all counts) · `docs/ai/` (workflow playbooks)

---

## How to read this doc

- **WORKFLOW sections** (Part 1) — end-to-end user journeys as they run today (chef accepts shift, klant signs hours, etc.). A flow that ends halfway says **Stops here today** and what to do instead.
- **DESIGNS** (Part 2) — ideas that are not built. Marked ❌ NOT BUILT.
- **WIRING sections** — every server-callable endpoint and what triggers it.
- **EVENT MAP** — single table of every email + every notification + every outbox event with all its recipients and triggers.
- **Flags** — a name like `EMERGENCY_CLAIM_ENABLED` means the code has a switch. Whether it is on in production is in `MEMORY.md`; the full list of names is in `docs/STATE.generated.md`.

---

# Part 1 — User-facing workflows

Each workflow lists: trigger, actors, route flow, state changes, side effects (emails / notifications / outbox / audit). Backend statuses use raw names here for technical accuracy — UI maps them via `humanStatus()`.

## 1.1 — Chef onboarding (application → portal access)

```
┌──────────────────────────────────────────────────────────────────┐
│ TRIGGER: Chef submits the form on /sollicitatie                   │
└──────────────────────────────────────────────────────────────────┘
   ↓
   submitApplicationAction → submitApplication()  →  src/lib/domain/applications.ts
   ↓
   INSERT chef_submissions (status='new', source='native_apply')
   ↓
   mailOfficeAboutLead()  →  src/lib/domain/lead-mail.ts
     EMAIL: recipientsForForm('chef-apply', 'chef_submission_received') → office
     mail refused → error_log · nobody at the office reached → BELL: 'lead.mail_failed' → every active owner
   confirmLeadToSender() → EMAIL: OwnerMessageEmail → the applicant
   (the old Jotform webhook POST /api/intake/chef works only with JOTFORM_WEBHOOK_SECRET, see §1.16)
   ↓
┌──────────────────────────────────────────────────────────────────┐
│ ADMIN ACTION: office reviews in /admin/business/inbox             │
│ and opens /admin/business/inbox/[kind]/[id]                       │
└──────────────────────────────────────────────────────────────────┘
   ↓
   markTriaged   → AUDIT: 'intake.triaged'
   markRejected  → AUDIT: 'intake.rejected'   (no mail to the applicant)
   convert       → convertChefSubmission()  →  src/lib/domain/conversions.ts
     looks first for a chef we already have (findSame() in src/lib/domain/new-people.ts). A likely
     double is a question for the office: link the application to that chef, or make a new one
   ↓
   NEW:  INSERT chefs (status='onboarding') · AUDIT: 'chefs.create'
   LINK: the profile stays as it is · AUDIT: 'intake.linked'
   UPDATE chef_submissions.status='converted'   (no mail, no bell and no login)
   ↓
┌──────────────────────────────────────────────────────────────────┐
│ ADMIN ACTION: office gives portal access on                       │
│ /admin/business/chefs/[id]                                        │
│ (doInviteAndActivate, or doInviteToPortal + doActivatePortal)     │
└──────────────────────────────────────────────────────────────────┘
   ↓
   inviteChefToPortal(chefId, actingUserId)  →  src/lib/domain/portal-invites.ts
   ↓
   INSERT users(kind='chef', status='invited') · UPDATE chefs.userId=fk
   AUDIT: 'portal.invite'
   ↓
   activatePortalUser(userId, actingUserId)
   ↓
   UPDATE users.status='active' · EMAIL: PortalInviteEmail(recipientKind='chef') → chef
   AUDIT: 'users.activate' (with `welcomeMail: true` when a mail should follow; + 'portal.invite_email_failed' when it did not go out)
   ↓
   ┌─ Chef clicks link → /login → magic-link → /chef
      Dashboard card → /chef/onboarding (saveDraftAction · submitOnboardingAction)
      AUDIT: 'chef.onboarding_draft_saved' · 'chef.onboarding_submitted'
```

Several chefs at once: §1.40. What the office can fill in for a chef: §1.41.

The klant side works the same way: `convertClientSubmission()` creates the klant with
status `prospect` (audit `clients.create`) or links to one we already have (`intake.linked`). A request that a klant
sent from the portal never becomes a new klant (error `known_client`): make a shift of it, §1.30.
The assistant can do these steps too, each on a card: `intake.convert` (linking with `clients` in `AI_ACTS`), `portal.invite`,
and `shifts.add` with `requestId`. `inviteClientToPortal()` +
`activatePortalUser()` run from `/admin/business/clients/[id]`. The klant finishes
`/client/onboarding`; the office then gets the bell `client_onboarding_completed` (event `client_signal`, Part 4.4).

**Without an application:** the office adds somebody by hand on `/admin/business/chefs/new` (`addChef`) or
`/admin/business/clients/new` (`addClient`). Same code, same question about a likely double, same audit
(`chefs.create` / `clients.create`, with in `via` how it was made). Adding sends nothing and gives no login: inviting is
a step of its own.

Sending in an onboarding form means agreeing, and only the person can do that: under "Bekijk als" both
`submitOnboardingAction`s refuse with the error `viewing-as`.

## 1.2 — Internal staff onboarding (PR-A)

```
┌──────────────────────────────────────────────────────────────────┐
│ TRIGGER: super_admin opens /admin/system/users/new                │
└──────────────────────────────────────────────────────────────────┘
   ↓
   inviteStaff(formData)  →  src/app/(admin)/admin/system/users/new/page.tsx
   ↓
   requirePermission("users", "invite")
   ↓
   inviteInternalStaff({ email, name, role, actingUserId })  →  src/lib/domain/portal-invites.ts
   ↓
   INSERT users(kind='internal', status='active') · INSERT user_roles · EMAIL: PortalInviteEmail(internal)
   AUDIT: 'users.invite_internal'
   ↓
   ┌─ User clicks → /login → magic-link → /admin → setup not finished → /admin/account/setup
       Wizard: password → 2FA → recovery codes → /admin/business
```

Until password and 2FA are set, every office page and action sends the colleague to the setup: the middleware checks it,
and so do `requireRole`, `requireAnyRole` and `requirePermission` (`src/lib/permissions.ts`). The session has no roles
until then (`src/lib/auth.ts`).

Someone with `team.manage` can also add a colleague on `/admin/business/team` (`addEmployee`).

## 1.3 — Internal staff 2FA reset by admin (PR-C0)

```
super_admin opens /admin/system/users/[id] → "Reset 2FA" section
   ↓
   reset2FA(formData)  →  /admin/system/users/[id]/page.tsx
   ↓
   requirePermission("users", "write")
   ↓
   Confirms target email match
   ↓
   resetInternalUser2FA({ targetUserId, actingUserId })  →  src/lib/domain/auth-admin.ts
   ↓
   UPDATE users SET totp_secret_encrypted=null, totp_enabled=false,
                     totp_enrolled_at=null, permissions_version+=1
   DELETE user_recovery_codes WHERE user_id=target
   AUDIT: 'auth.totp_reset_by_admin'
   ↓
   ┌─ Target's next request → JWT permissionsVersion mismatch → /login
       Even old device cookies fail because enrolledAtMs no longer matches.
```

## 1.4 — Forgot password (PR-C)

```
/login → "Wachtwoord vergeten?" → /login/forgot-password
   ↓
   submit(formData) — email + Turnstile + rate-limit
   ↓
   requestRecovery({ email, intent: 'password', origin })  →  src/lib/domain/recovery.ts
   ↓
   the browser goes to /verify first (same UI and same speed for known/unknown — no enumeration)
   ↓  after that answer:
   IF internal + active + has_password + totp_enabled:
     createIntent(userId, 'password') → 64-char hex token, 15-min TTL
     EMAIL: RecoveryEmail(intent='password') → user
     AUDIT: 'auth.recovery_requested'
   ↓
User clicks email link → /recover/password?token=…
   ↓
   peekIntent(token, 'password') — non-mutating check
   ↓
   Form: current TOTP code + new password (twice)
   ↓
   submit(formData) — validates TOTP, then password, THEN consumes intent atomically
   ↓
   UPDATE users SET password_hash=…, password_set_at=now(), permissions_version+=1
   AUDIT: 'auth.password_reset'
   ↓
   redirect /login?reset=password
```

## 1.5 — Lost 2FA (PR-C)

```
Similar to 1.4 but intent='totp'. Recovery page asks for a single recovery code.
On consume: UPDATE users SET totp_secret_encrypted=null, totp_enabled=false,
                              totp_enrolled_at=null, permissions_version+=1
            DELETE user_recovery_codes WHERE user_id AND used_at IS NULL
AUDIT: 'auth.totp_recovery_used'
Redirect /login?reset=2fa  →  user logs in via magic-link → middleware → setup-wizard step 2 (re-enroll)
```

## 1.6 — Shift proposal → chef accept → admin confirm (current)

```
ADMIN: matches chef to shift — on /admin/business/shifts/[id] (propose), in the
       dashboard fill drawer (proposeFromDashboard), on /admin/planning
       (proposeFromCockpit) or through the assistant (§1.36)
   ↓
   proposePlacement(shiftId, chefId, { proposedBy, … })  →  src/lib/domain/matching.ts
   ↓
   CHECKS: checkPlacement()  →  src/lib/domain/placement-guard.ts, one place for every way to plan a chef
     STOP, also with a reason: a cancelled shift
     REASON of at least 10 characters (AUDIT: 'placements.compliance_override'): chef already accepted
       or confirmed on another shift at that time · shift already full · day blocked by the chef, the
       office or approved time off · COMPLIANCE_HARDGATE_ENABLED: papers missing or run out ·
       KLANT_BLACKLIST_GATE_ENABLED: this klant blocked the chef · the office agreed: not at this klant
       any more
     WARNING: level too low, not enough rest, a long day or week; a blocked chef when that switch is off;
       the office agreed: rather not at this klant
     With WORKING_TIME_HARDGATE_ENABLED a chef in payroll who would go over the legal hours or rest is
       a STOP, and the weekly rest takes a REASON. For a zzp chef it stays a warning
     → 'blocked': the dashboard and /admin/planning send you on to the shift page, which says why and
       has the field for the reason (?err=geblokkeerd&chef=…)
   ↓
   INSERT placements (status='proposed', proposedAt=now(), expiresAt=now()+OFFER_EXPIRY_HOURS)
   UPDATE shifts 'request' → 'open'
   AUDIT: 'placements.propose' (written by the screen or the tool, not by proposePlacement)
   sendProposalNotifications():
     EMAIL: ShiftProposedEmail → chef, says until when accepting is possible
     BELL: 'shift_proposed' (+ push / WhatsApp outbox rows)
     EMAIL: ChefProposedKlantEmail → recipientsForClient('chef_proposed') · BELL: 'chef_proposed'
   ↓
CHEF: /chef shows pending proposal → /chef/shifts/[placementId] → respond({decision})
   → answerOffer()  →  src/lib/domain/chef-response.ts
   ↓
   NO: always possible while the placement is 'proposed', also after the deadline. The chef's own
     words → internal placement_comments row
   YES: refused when the offer is expired, the shift has started or is full, the chef has another
     shift at that time, or the working time is a STOP (the office then gets the bell
     'offer_refused_working_time', once per offer)
   BOTH: refused when the office changed the offer after the chef opened it (error 'changed')
   ↓
   UPDATE placements SET status='accepted'/'rejected', respondedAt=now()
     WHERE chef_id = self AND status='proposed'
   AUDIT: 'placements.chef_accepted' or '.chef_rejected' · chef_events 'proposal_accepted'/'proposal_rejected'
   BELL: 'offer_accepted' or 'offer_declined' → everybody who may plan (shifts.write), + push when the
     shift starts within 24 hours. A no shows the reason the chef chose, never the chef's own words
   NO ANSWER: /api/cron/offer-expiry gives the office the bell 'offer_expired' (event `shift_alert`, Part 4.4)
     (flag OFFER_EXPIRY_SWEEP_ENABLED for a trial that only counts, plus OFFER_EXPIRY_SWEEP_SEND to send;
     at most 14 days old, 20 per run); the placement itself stays 'proposed'. An expired offer holds
     no place, and the shift page can send it again with a new deadline
   ↓
ADMIN: confirms on /admin/business/shifts/[id] (setPlacementStatus), on the dashboard, on
       /admin/planning, on the planbord or through the assistant. Every route →
       transitionPlacement()  →  src/lib/domain/placement-transition.ts
   ↓
   The same CHECKS as for a proposal, again. A person can go on with a reason, except in the
     batch confirm of the planbord (§1.24)
   ↓
   UPDATE placements SET status='confirmed', confirmedAt=now() + recomputeShiftStatus()
     same transaction: recordAgreement() keeps what was agreed on the placement (agreed_client_rate_cents;
     terms_version with CLIENT_TERMS_ENABLED) and empties both sent times below
   AUDIT: 'placements.confirmed' (with the rate and the terms version)
   ↓  after the commit, src/lib/domain/placement-confirmation.ts
   sendClientConfirmation(): EMAIL ShiftConfirmedClientEmail → recipientsForClient('shift_confirmed') ·
     BELL: 'shift_confirmed'. CLIENT_TERMS_ENABLED puts the rate and the link to the terms in the mail,
     WAADI_NOTICE_ENABLED the lending notice for a chef who is lent out. client_confirmation_sent_at and
     lending_notice_sent_at are filled only when the mail really went to the klant
   sendChefConfirmation(): EMAIL ShiftConfirmedChefEmail → chef · BELL: 'shift_confirmed'
   ↓
   After the shift → hours, §1.26
```

The shift page shows whether the klant got the confirmation. **Stuur de bevestiging opnieuw** (`resendConfirmation`)
sends the same mail again until the shift starts, audit `placements.client_confirmation_resent`.

**When it falls through:**

- The chef cancels in the portal → §1.27.
- The office presses **Chef valt uit** on the shift page: `chefValtUit` →
  `chefDropsOut()` in `src/lib/domain/chef-drops-out.ts` → `transitionPlacement(newStatus='cancelled')`, audit
  `placements.chef_valt_uit`. The assistant uses the same function (`placements.take_off`, with `AI_ACTS`). Sick and no-show also write a
  `chef_events` row; "anders" does not. The chef gets the bell and push `replacement_handover` ("ga niet naar de
  locatie") with `REPLACEMENT_HANDOVER_ENABLED` and a mail with `SHIFT_NEWS_CHEF_ENABLED`; after a no-show the chef
  gets nothing. The klant gets a neutral mail and the bell `chef_unavailable` with `SHIFT_NEWS_CLIENT_ENABLED`. When
  somebody was not told, the shift page names them, with a link to find a replacement; otherwise the dashboard fill
  drawer opens and says who knows it already.
- The office takes back an offer that has no answer yet: with `SHIFT_NEWS_CHEF_ENABLED` the chef gets a mail and the
  bell `offer_withdrawn`. After a yes it is the same news as for **Chef valt uit**.
- The office cancels the whole shift: `cancelShift` → `cancelShift()` in `src/lib/domain/shift-cancel.ts`, audit
  `shifts.cancelled`. Refused for a finished shift and for one with hours. Chefs who were asked, accepted or confirmed
  get a mail and the bell `shift_cancelled`. The klant gets a mail and the bell `shift_cancelled` with
  `SHIFT_NEWS_CLIENT_ENABLED`. The page names who was told and who was not: call them. The assistant uses the same
  function (`shifts.cancel`, with `AI_ACTS`). A new shift that the assistant made by mistake goes back with
  `takeShiftBack()`: the same audit row with `takenBack`, and nobody hears it, because nobody was asked for it yet.
- The office changes the shift → §1.11.
- The klant asks for it → §1.11.

## 1.7 — Klant submits in-portal shift request (PR-F3)

```
/client/request → submitPortalRequest(_answer, form) → createPortalRequest()  →  src/lib/domain/portal-request.ts
   ↓
   requireClientSelf()  →  resolves clientId via session.user.id → clients.userId
   ↓
   REFUSED with a sentence in the form: a day in the past, or the same request again within an hour
   INSERT client_submissions (status='triaged', source='client_portal', unique external_id: a second
     click makes no second request)
   AUDIT: 'client.portal_request_submitted'
   ↓
   BELL: 'client_portal_request' → office (event client_portal_request, Part 4.4), one per request,
     also when it repeats
   EMAIL: recipientsFor('client_portal_request') → the people set for it, else every active owner, recorded.
     Mail and bell reach nobody → BELL 'lead.mail_failed' → owners (`mailOfficeAboutLead`)
   A klant whose data was erased: no bell and no mail as above. Only whoever is set for 'privacy_request' hears
     it, by mail, or by bell when that mail does not leave
   ↓
   redirect /client/request?ok=<number of requests>
```

A repeating request writes one `client_submissions` row per date. With `CLIENT_PORTAL_NEW_ENABLED` the form also asks for
times, break, the contact on site and the address, and with `CLIENT_INVOICE_DETAILS_ENABLED` for an order number.
Nothing is planned yet at this point: the office turns the request into a shift by hand, see §1.30.

## 1.8 — Chef availability blocking (PR-F2)

```
/chef/availability → tap a date, or "Periode blokkeren" and tap the first and last day
                     (shift-click works too)
   ↓
   toggleDate(iso, blocked) OR setRange(start, end, blocked)
   ↓
   requireChefSelf() → setChefDays()  →  src/lib/domain/chef-availability.ts
   ↓
   INSERT/UPDATE/DELETE chef_availability (chefId, date, available=false, source='chef')
   AUDIT: 'chef.availability_updated' or '.availability_range_updated'
     (after: from, to, state, source, days)
```

`setChefDays()` also serves the office, on the chef page (`setDays`) and through the assistant
(`chefs.set_availability`), both with `source='office'`. Every change of days ends in `writeChefDays()`, approved time off
too (`source='time_off'`, §1.32). A chef changes only the days the chef set. Blocking takes nobody off a shift: the page
shows the shifts that are already planned in that period.

Same page, same guard: `quickBlock` (today, tomorrow, this weekend or the rest of the week), `repeatLastWeekAction` (the
days the chef blocked last week, seven days later; audit `chef.availability_repeat_week`), `confirmDaysAction` (the days
the chef can work) and `savePreferences` (travel radius, earliest start, on call for spoed; audit
`chef.work_preferences_updated`; closes an open data request that asked for the preferences, §1.29).

`confirmDaysAction` → `confirmDays()` in `src/lib/domain/chef-availability.ts` saves the ticked days of the next seven
as `available=true`, rows and audit `chef.availability_confirmed` in one transaction. A day that is no longer ticked is
withdrawn, a blocked day stays blocked. A mistake comes back as `?error=no_days` or `?error=failed`.

## 1.9 — Klant shift hub (PR-KLANT-0, the canonical klant route)

`/client/shifts/[shiftId]` is the klant's single source of truth for one
shift. Every shift-related dashboard card links here FIRST (hub-canonical
rule); only global actions (nieuwe aanvraag, agenda, profiel) bypass it.

```
/client/shifts/[shiftId]  →  src/app/(client)/client/shifts/[shiftId]/page.tsx
   ↓
   requireClientSelf()  →  resolves clientId via session.user.id → clients.userId
   ↓
   clientPlacements([shiftId])  →  src/lib/domain/client-shifts.ts  (never returns drafts)
   ↓
   clientShiftStatus(shiftStatus, placements)  →  src/lib/client-shift-labels.ts
      →  a cancelled shift comes first; else the placement that decides: completed, confirmed,
         accepted, proposed, no_show, cancelled, rejected
      →  getClientShiftLabel() → { humanStatus, nextStep, allowedActions[] }  (NO raw statuses)
      →  hours lifecycle takes precedence over placement lifecycle
   ↓
   listVisibleComments(placementId, { kind:'client', userId })
      →  src/lib/domain/comments.ts  →  ownership checked, then WHERE visibility='client_visible'
   ↓
   Renders 7 fixed sections: header · status+WhatHappensNext · chefs ·
   uren · feedback · acties · berichten
   (chef preview §1.12 · change/cancel §1.11 · rating §1.14)
```

**Foundations primitives shipped here (wired by later PRs):**

| Primitive | File | Purpose |
|---|---|---|
| `clientShiftStatus()` | `src/lib/client-shift-labels.ts` | shift + placements → the placement that decides + its label. Used by list, hub, week and dashboard |
| `getClientShiftLabel()` | `src/lib/client-shift-labels.ts` | status → {humanStatus, nextStep, allowedActions} |
| `clientPlacements()` | `src/lib/domain/client-shifts.ts` | the chefs a klant may see per shift, for list, hub and week |
| `WhatHappensNext` | `src/components/client/WhatHappensNext.tsx` | "Wat gebeurt er nu?" line (tone: neutral/action/done) |
| `addPlacementComment()` | `src/lib/domain/comments.ts` | trim + validate 1–1000 + plain-text + audit `placement_comments.created` |
| `listVisibleComments()` | `src/lib/domain/comments.ts` | ownership-checked visibility scopes (admin=all · client=client_visible · chef=chef_visible) |
| `sendOfficeMessage()` | `src/lib/domain/comments.ts` | a message of the office: `addPlacementComment()` and telling the reader (§1.12) |
| `recipientsForClient()` | `src/lib/domain/client-recipients.ts` | single klant email-routing seam (see Part 4.5) |

> **Rule:** `placement_comments` (with a `visibility` enum) replaces
> ad-hoc `placements.notes` blobs for all multi-actor comments. Klant
> input NEVER touches `placements.notes`. See `docs/ai/rag-source-catalog.md`.

AI playbook: `docs/ai/workflow-playbooks/client-shift-hub.md` ·
Tool contracts: `docs/ai/tool-contracts/client-tools.md` ·
Migration: `drizzle/0020_klant_foundations.sql`

## 1.10 — Klant profile editing (PR-KLANT-1, sectioned + finance-protected)

`/client/profile` — two authority zones. Field authority is documented in
`docs/ai/source-of-truth-map.md`.

```
DIRECT EDIT (instant) — saveClientProfile(formData)
   src/app/(client)/client/profile/page.tsx
   fields: contactName · phone · email(comms) · shiftAddress · city ·
           shiftArrivalNotes · billingEmail
   ↓
   UPDATE clients SET … ; AUDIT 'client.profile_updated' ; outbox 'client.updated'
   ↓
   if billingEmail changed AND old existed:
      EMAIL BillingEmailChangedKlantEmail → OLD billing address
      (anti-takeover; NOT via recipientsForClient — must reach the OLD addr)
   ↓
   redirect ?ok=saved ; a field that is too long comes back as a sentence in the form
      (limits in src/lib/profile-limits.ts; an older, longer text that did not change may stay)
   NOTE: editing shiftAddress/city affects only FUTURE requests/templates;
         existing shifts keep their snapshot (correction round 3, #2).

REQUEST CHANGE (admin approves) — requestClientChange(formData)
   fields: companyName · kvk · btw · paymentTermsDays · billingAddress · authEmail
   ↓
   INSERT client_change_requests (status='pending')
   AUDIT 'client.change_requested'
   EMAIL admin (recipientsFor 'client_portal_request', inline React)
   ↓
   redirect ?ok=requested
   ↓
ADMIN: /admin/business/clients/[id] → Wijzigingsverzoeken
   approveClientChange / rejectClientChange
   → decideClientChange()  →  src/lib/domain/client-changes.tsx (atomic: WHERE status='pending')
   ↓
   on approve: apply value (clients column, or users.email for authEmail) +
               outbox 'client.updated', only when a value was written
               a recurring shift (field 'template:<id>', §1.13) is not changed by this: the klant
               reads "Akkoord, wij passen het aan" and the office does it by hand
   AUDIT 'client.change_approved' | 'client.change_rejected'
   EMAIL klant outcome via recipientsForClient(clientId,'generic') (inline React)
```

Server actions: `saveClientProfile` · `requestClientChange` (klant page) ·
`approveClientChange` · `rejectClientChange` (admin clients/[id]).
Emails: `BillingEmailChangedKlantEmail` + 2 inline-React (admin notify, klant
outcome). AI playbook: `docs/ai/workflow-playbooks/client-profile-change.md` ·
Migration: `drizzle/0021_client_change_requests.sql`.

## 1.11 — Klant never trapped: retract submission + change/cancel any shift (PR-KLANT-2)

Two escape hatches so a klant always has an action (A and B), and how the office changes a shift (C).

```
A) RETRACT a still-pending portal submission — /client/requests
   cancelSubmission(formData) → cancelClientSubmission()  (domain)
   ↓ ownership: source='client_portal' + client_submissions.client_id = own klant
   ↓ atomic UPDATE client_submissions SET status='cancelled_by_client'
     WHERE id=? AND status IN ('new','triaged')  (else "al in behandeling")
   AUDIT client_submission.cancelled_by_client ; admin notify email ;
   BELL 'client_request_withdrawn' → office, opens /admin/business/inbox/client/[id]

B) CHANGE / CANCEL an existing shift — /client/shifts/[shiftId] (hub modals)
   requestShiftChangeAction(formData)  →  createShiftChangeRequest()  (domain)
   ↓ reason >= 5 ; ownership (shift.clientId == client.id)
   ↓ shift cancelled or already begun → refused (error 'closed'): phone the office
   ↓ one OPEN request per (shift, kind): pre-check + partial-unique backstop
     → duplicate → "Je hebt al een verzoek openstaan"
   ↓ CANCEL with CLIENT_CANCEL_FEE_ENABLED: the form shows what cancelling costs now. Refused with
     'cost_changed' when the klant has not seen those costs; else shown_cost_percent and
     shown_cost_cents are kept with the request
   INSERT client_shift_change_requests (status='pending')
   AUDIT client_shift_change.{change,cancel}_requested
   BELL 'client_shift_change_requested' → office, opens /admin/business/inbox
   EMAIL admin ClientChangeRequestAdminEmail (recipientsFor 'client_portal_request'), with the
     costs that were shown
   ↓
ADMIN: /admin/business/inbox "Klant-verzoeken" queue
   decideShiftRequest(formData) → decideShiftChangeRequest()  (domain)
   ↓ inbox.triage ; saying yes also takes shifts.write ; not under "Bekijk als"
   ↓ atomic flip pending→approved/rejected
   ↓ approve a CANCEL → cancelShiftIn() (src/lib/domain/shift-cancel.ts) in the SAME transaction:
     the shift and its live placements are cancelled ; AUDIT shifts.cancelled ;
     chefs who were asked, accepted or confirmed get a mail + notification
     'shift_cancelled' (only asked → a neutral text without the reason)
     error 'started' when the shift has begun or has hours: the request stays open
   ↓ approve a CHANGE → /admin/business/shifts/[id]/bewerken?verzoek=<id>: saving the shift is the yes
   AUDIT client_shift_change.{approved,rejected}
   EMAIL klant ClientChangeRequestOutcomeKlantEmail, with what was changed (recipientsForClient
     'client_shift_change_requested') + notification 'client_shift_change_decided'

C) THE OFFICE CHANGES A SHIFT — /admin/business/shifts/[id]/bewerken, with or without a request
   save(_previous, formData) → updateShift()  →  src/lib/domain/shifts.ts
   ↓ refused: finished or cancelled shift ; somebody else saved it meanwhile ; fewer chefs than are
     confirmed ; time, address, role or rates once the shift has begun or has hours
   ↓ these count for a chef: other times, another role or address, or a lower rate (not for a chef with an own rate)
   ↓ chef who was ASKED → gets the offer again, with a new deadline when it had one. An offer that lapsed stays closed
   ↓ chef who said YES → the office chooses per chef:
       "opnieuw vragen" (SHIFT_NEWS_CHEF_ENABLED, until 24 hours before the start) → status 'proposed',
         AUDIT placements.asked_again
       "akkoord" (spoken to the chef) → stays, AUDIT placements.agreed_to_change
   ↓ other times or role: the CHECKS of §1.6 again, with a reason where one is needed
   AUDIT shifts.updated (before and after)
   EMAIL ShiftNewsEmail + BELL 'shift_changed' → chef (+ push when asked again), SHIFT_NEWS_CHEF_ENABLED
   EMAIL ShiftNewsEmail + BELL 'shift_changed' → klant, SHIFT_NEWS_CLIENT_ENABLED, only when time, address,
     role or the number of chefs changed ; with a request the klant hears it in the outcome of B
   The page names who was told and who was not
```

The assistant changes a shift with the same function (`shifts.update`), but refuses when a chef is confirmed or when the
change is something a chef who said yes has to agree to: use the page for that. It can refuse a change request of a
klant, not approve one.

## 1.12 — Chef preview + structured comments (PR-KLANT-3, no schema)

Klant sees the proposed chef BEFORE confirm, can comment (no veto), reads
admin replies. All comments are `placement_comments` — `placements.notes` is
NEVER touched by klant input.

```
ADMIN proposes → proposePlacement()  src/lib/domain/matching.ts
   ↓ (existing) chef email
   ↓ (PR-KLANT-3) klant email ChefProposedKlantEmail (recipientsForClient
     'chef_proposed') + notification 'chef_proposed' → /client/shifts/[id]
   ↓
KLANT hub /client/shifts/[shiftId]:
   - proposed-chef card: name · vakniveau · ervaring + "Waarom voorgesteld?"
     reasons (getMatchReasonsForPlacement — positive/clientVisible ONLY,
     never internal warnings)
   - ChefFeedbackForm → sendChefComment() → addPlacementComment(
       authorKind='client', visibility='client_visible')  [ownership-checked]
   - klant comment → admin email (recipientsFor 'client_portal_request')
   - copy is "Stuur opmerking" — NEVER "Akkoord/Goedkeuren" (no veto)
   ↓
ADMIN shift detail /admin/business/shifts/[id]:
   - sees ALL comments (listVisibleComments kind='admin')
   - replyComment() → sendOfficeMessage(visibility selectable: client_visible |
     chef_visible | internal), also behind the assistant tool placements.reply
     chef_visible   → BELL + push 'office_message' → chef (SHIFT_NEWS_CHEF_ENABLED), without the text
     client_visible → EMAIL ShiftNewsEmail with the text + BELL 'office_message' → klant
                      (SHIFT_NEWS_CLIENT_ENABLED)
     internal       → tells nobody
     the same text again within 2 minutes is refused
   ↓
KLANT hub "Berichten": admin replies with visibility='client_visible' appear.
```

`getMatchReasonsForPlacement` reuses the extracted `buildReasonsAndWarnings`
(shared with `findMatchesForShift` — one source of truth). The hub has a place
for the chef photo (`ChefAvatar`, initials fallback): `/api/chef-photo/[id]`
serves a klant only a clientVisible+verified photo of a chef placed on one of
THEIR shifts, and the hub query has the same gate (`chefDocuments` where
clientVisible + verifiedAt + not deleted). **Today the klant sees initials:** no
screen sets those two fields on a photo.
Client component: `ChefFeedbackForm`. Email: `ChefProposedKlantEmail`.
AI playbook: `docs/ai/workflow-playbooks/chef-preview-comment.md`.

## 1.13 — Recurring shift templates (PR-KLANT-4, migration 0023)

Admin defines a weekly pattern; a daily worker materializes real shifts.
Overnight (17:00–01:00) + DST handled in Postgres via AT TIME ZONE. Generated
shifts are independent — editing a template never rewrites existing shifts.

```
ADMIN /admin/business/templates/new → createTemplate()
   INSERT shift_templates (day_of_week [Postgres DOW 0=Sun], starts/ends time,
     ends_next_day, headcount, rates, generate_horizon_days)
   live preview-before-save (TemplateForm client component, no round-trip)
   AUDIT shift_templates.created
   ↓
WORKER workers/generate-recurring-shifts.ts (daily 04:00 Amsterdam, in supervisor JOBS)
   for each active template not generated in 6h:
     INSERT shifts SELECT generate_series(today, today+horizon) in Dutch days, filtered by DOW,
       minus shift_template_exceptions, startsAt/endsAt via
       AT TIME ZONE 'Europe/Amsterdam' (+1 day when ends_next_day OR end<=start),
       location ← clients.shift_address (snapshot), status='open'
     ON CONFLICT (source_template_id, source_template_date)
       WHERE source_template_id IS NOT NULL DO NOTHING   ← partial-index match!
   UPDATE last_generated_at ; AUDIT shift_templates.generated
   ↓
ADMIN /admin/business/templates/[id]:
   addException / removeException (skip dates) · toggleActive (pause/resume)
   shows next dates AND exceptions side-by-side
   ↓
KLANT /client/templates: friendly weekly view + requestTemplateChange()
   → client_change_requests field='template:<id>' (admin sees in same tab)
```

Pure helpers: `src/lib/shift-template-format.ts` (previewDates, formatPattern,
formatTimeRange, durationHours — used by both admin preview + klant view).
Client components: `TemplateForm` · `ExceptionsManager`.
AI playbook: `docs/ai/workflow-playbooks/recurring-shift-template-change.md`.

> **Gotcha (caught by smoke):** a PARTIAL unique index requires the matching
> predicate in `ON CONFLICT … WHERE …` or Postgres errors 42P10. Both the
> worker and `scripts/smoke-klant-templates.mjs` include it.

## 1.14 — Rating loop (PR-KLANT-5, migration 0024)

Structured klant feedback (stars + tags) — INTERNAL-ONLY V1.

```
approveHoursRow() (src/lib/domain/hours.ts) — after hours admin-approved:
   EMAIL RatingPendingKlantEmail (recipientsForClient 'rating_pending')
   + notification 'rating_pending' → /client/shifts/[id]/rate
   + /client dashboard "Beoordeel je chef" card (approved hours, no rating yet)
   ↓
KLANT /client/shifts/[shiftId]/rate → submitRatingAction → submitRating()
   ownership (placement→shift→client) · stars 1–5 · sanitizeTags (drops unknown)
   INSERT ratings (placement_id UNIQUE = double-submit guard)
   then recompute chefs.average_rating + rating_count (sequential — neon-http
   has no interactive tx; rollup is a self-healing cache, ratings is truth)
   AUDIT ratings.created
   ↓
VISIBILITY (encoded in src/lib/domain/ratings.ts, not just docs):
   getChefAverageForAdmin → full avg + count + recent (admin chef-detail)
   getChefSummaryForChef  → average NULL until ratingCount >= CHEF_AVERAGE_MIN_COUNT
                            (3, in src/lib/rating-tags.ts) (chef profile)
   getChefPreviewForKlant → no rating data at all (V1)
```

- Every approve button uses `approveHoursRow()`, so the invitation goes out from each of them (§1.26).
- After 4 or 5 stars the klant can press "vaste favoriet": `setFavoriteChefAction` → `clients.favoriteChefIds`, audit
  `clients.favorite_chef`. The candidate list on the shift page then puts this chef higher for this klant; the
  dashboard drawer and the assistant do so with `MATCHING_FAVORITES_ENABLED`.
- The office can add its own rating on the chef page: `rateChefInternally`, audit `ratings.internal_created`.
- With `RATING_FOLLOWUP_ENABLED` a low rating makes an agenda item and the bell `rating_follow_up` for the office
  (event `client_signal`, Part 4.4).

Tags: `src/lib/rating-tags.ts` (positive + negative, Dutch labels, soft hints;
negative tags need human review before penalizing — `ai-safety-rules.md`).
Client component: `RatingForm`. Email: `RatingPendingKlantEmail`.
AI playbook: `docs/ai/workflow-playbooks/client-rating-feedback.md` ·
Tool contract: `docs/ai/tool-contracts/rating-tools.md`.

## 1.15 — Privacy-request fulfillment (PR-AVG-1, migration 0025)

A data subject (chef / klant contact / off-portal person) files an AVG request;
a super_admin works it through the 30-day SLA. Source of truth for what is erased, kept and shown per
table: `src/lib/domain/privacy-register.ts`; the reasons are in `docs/privacy/pii-inventory.md`. A deletion
request stays `in_progress` until the last file is gone.

```
INTAKE (two paths):
  Portal — /chef/privacy · /client/privacy → createPrivacyRequest(channel='portal',
    identity='verified' via session) → audit privacy.request_created → admin email
  Off-portal — /admin/system/privacy-requests/new (super_admin) →
    createPrivacyRequest(channel=email/phone/whatsapp/letter, identity='not_started')
  Both: dueDate = 23:59 Dutch time on the thirtieth calendar day ; notify recipientsFor('privacy_request')
    (nobody set: every active owner and super admin)
  Akkoord intrekken — /chef/privacy · /client/privacy → takeBack → takeBackAgreement()
    (src/lib/domain/consent-withdrawal.ts) → row '<document>:ingetrokken' in consent_log · audit
    privacy.consent_withdrawn · a privacy request of type 'other', so the office looks at it
   ↓
SUPER_ADMIN cockpit /admin/system/privacy-requests (overdue · within 7 days · waiting-identity counts, in calendar days)
   ↓ detail [id] stepper:
   claimPrivacyRequest (pending→in_progress)            audit privacy.request_claimed
   setIdentityVerification (status/method/notes)        audit privacy.identity_verified
   logRequestMessage (inbound/outbound/internal)        audit privacy.message_logged
   extendSla (reason + new dueDate, until the end of that day + requester notice)
                                                         audit privacy.request_extended
   withdrawRequest (→withdrawn)                          audit privacy.request_withdrawn
   decidePrivacyRequest (fulfilled/partial/rejected + notes → requester email)
                                                         audit privacy.fulfilled/.rejected
```

Identity is **evidence** (status/method/by/at/notes), not a checkbox; export +
erasure execution (PR-AVG-2) are blocked until `identity_status='verified'`.
Domain: `src/lib/domain/privacy.ts`. Emails: `PrivacyRequestReceivedAdminEmail`
· `PrivacyRequestOutcomeEmail` · `PrivacyRequestExtensionEmail`. Correspondence
log: `privacy_request_messages`. AI playbook (extend): `docs/ai/workflow-playbooks/privacy-request.md`.

Only the person can take the agreement back, so not under "Bekijk als". With `AVG_CONSENT_ENFORCED` the portal then stays
closed until the person agrees again; without it the portal asks again. Shifts, hours and invoices stay as they are.

The outcome mail goes out after a decision and after a correction. After an erasure no mail goes out: the office tells the
person itself.

An erasure also reaches what is about the person elsewhere: the name and phone number of a contact on site are emptied on
every shift, whichever klant it is for, and so is what the search of the assistant keeps (`erasePersonRows()` in
`src/lib/domain/privacy-erasure.ts`).

When somebody who was erased sends in a form again, the submission stands apart in the inbox and the office gets
`ErasedResubmissionAdminNotice` (`recipientsFor('privacy_request')`). When that mail did not leave, the bell
`privacy_request` says it.

After a backup is restored, everybody who was erased has to be erased again:
`npx tsx scripts/replay-erasure-tombstones.ts` counts who is back, and with `--execute` it erases them with the same
function and the same list as the erasure itself, so hours, payroll and invoices stay (audit
`privacy.erasure_replayed`). It needs the `RATE_LIMIT_HASH_SECRET` of production to recognise an address. Run it before
anybody can sign up on that database: when somebody is back from the old data and has also signed up again, both go. A
sign-up from after the erasure with nothing old beside it stays. The steps, with what to copy first, are in
`docs/privacy/backup-erasure-policy.md`.

---

## 1.16 — Native public intake + Jotform retirement (PR-K2-1/K2-2, no migration)

Public CTAs no longer link out to Jotform — they hit native forms that land in our own DB.

```
Klant "Personeel aanvragen"   /horeca-personeel-aanvragen
  (/aanvragen is a permanent redirect to it, src/lib/seo-redirects.ts)
  page → publicForm('client-request') → <ClientRequestForm>
    (not published, or it cannot be read: the page shows the mail address and the phone number)
  submit → submitClientRequestAction (honeypot + client_request_ip rate-limit)
         → cleanOrigin() (src/lib/origin.ts): which page and which site or advert somebody came from. It is stored
           in the column origin, never in raw_payload. The same for the other two forms
         → submitClientRequest() (a date in the past is refused)
         → client_submissions (source 'native_request', status 'new')
         → mailOfficeAboutLead(): recipientsForForm('client-request', 'client_submission_received')
         → confirmLeadToSender(): confirmation to the sender (a klant is addressed with "u", a chef with "je")
  admin edits the form live at /admin/business/forms/client-request

Chef "Aanmelden als chef"     /sollicitatie  (already native — PR-FB-5; same publicForm() and fallback)
Contact "Stuur een bericht"   /contact-us <ContactForm>  (was a mailto: form)
  submit → submitContactAction → submitContactMessage()
         → client_submissions (source 'native_contact')
         → mailOfficeAboutLead(): recipientsForForm('contact', 'client_submission_received')
           (the subject starts with "SPOED:" when isUrgent() finds that it cannot wait; no confirmation to the sender)
```

The office mail of all three forms and of the Jotform webhooks goes through `mailOfficeAboutLead()`
(`src/lib/domain/lead-mail.ts`). A refused mail is written to `error_log`; when nobody at the office was reached, every
active owner gets the bell `lead.mail_failed` with a link to the inbox item. `/sollicitatie` and
`/horeca-personeel-aanvragen` also send the sender a confirmation (`confirmLeadToSender()`, OwnerMessageEmail); the
webhooks do not.

CTAs read `site.intake.{chef,client}` (`src/lib/site.ts`). The old form routes `/api/intake/{chef,client}` are closed: without `JOTFORM_WEBHOOK_SECRET` they answer 410. With it they take only a delivery with that key in the address (else 401), rate limited per IP (`intake_webhook_ip`). `/admin/system/webhooks` shows what came in and can process it again, and the button for a test delivery is there only with the key. Files: `src/lib/domain/{client-requests,contact-messages}.ts`, `src/app/horeca-personeel-aanvragen/*`, `src/app/contact-us/{ContactForm.tsx,actions.ts}`, `src/lib/intake/handler.ts`. Smoke: `scripts/smoke-klant-native-intake.mjs`.

## 1.17 — Chef respond() works on the chef's own placement only (PR-K2-4)

`respond()` in `/chef/shifts/[placementId]` (accept/reject a proposed placement) → `answerOffer()` in `src/lib/domain/chef-response.ts`. The placement is looked up through `chefs.userId`, so a chef only reaches their own, and the answer only counts while it is still `proposed` (else `?error=stale`) and only for the offer as the chef read it (else `?error=changed`). The chef's own words with a no become an internal `placement_comments` row. This is the "Auth IS the lookup" hard rule. Every new `(client)` or `(chef)` loader and action must follow the same pattern.

## 1.18 — Klant venue preferences (PR-K2-5, no migration)

The klant self-describes their venue so the match is better — **without picking the chef** (the "no veto" rule stands; K2-3 chef approve/decline was dropped for this).

```
/client/profile  "Jouw zaak & voorkeuren" (DIRECT-edit, like shiftArrivalNotes)
  → clientType  (select, CLIENT_TYPE_OPTIONS)   → clients.client_type
  → clientTags[] (chips,  CLIENT_TAG_OPTIONS)    → clients.client_tags
  saveClientProfile validates against the shared client-taxonomy (no free text),
  audit + outbox 'client.updated'. New shifts snapshot these → domain/matching.ts
  already reads clientType/clientTags for match reasons. favoriteChefIds can also
  grow through the rating step (§1.14); blockedChefIds stays ADMIN-only.
```

Vocab source of truth: `src/lib/domain/client-taxonomy.ts` (shared by the admin client editor, chef filters, matching reasons). Smoke: `scripts/smoke-klant-preferences.mjs`.

## 1.19 — Klant KPI card (PR-K2-6, no migration)

`/client` "Jouw cijfers" — read-only aggregates scoped to `clients.userId`: komende (confirmed, future) + afgeronde shifts, uren te tekenen (`shiftHours.status='submitted'`), 30-dagen besteed (`Σ worked_minutes × client_rate_cents / 6000`, approved/exported only — rates are snapshotted on the hours row, there is no client "master rate"), meest-ingezette chef. All inline in the dashboard page.

## 1.20 — Klant mail-voorkeuren (PR-K2-7, no migration)

`/client/notifications` has toggles for the MUTABLE categories (`chef_proposed`, `shift_confirmed`, `hours_ready_to_sign`, `client_shift_change_requested`, `rating_pending`) → `savePrefsAction` → `setPrefs` → `notification_prefs`. Gating is central: `recipientsForClient` checks `shouldSendToUser(client.userId, event)` for mutable events and returns `[]` if muted. Everything else always sends: `billing_email_changed` (anti-takeover), `invoice_sent`, `hours_approved`, `hours_admin_rejected`, `generic`. Vocab: `CLIENT_NOTIFICATION_PREFS` in `src/lib/domain/client-recipients.ts`. The `hours_ready_to_sign` toggle covers the first mail after the chef submits hours and the reminders; the bell always lands (§1.26).

## 1.21 — Admin per-form recipients (PR-K2-8, no migration)

`recipientsForForm(slug, fallbackEvent)` reads a `form:<slug>` row in `notification_routes` (enabled+recipients = override · enabled+empty = fallback · disabled = mute), else the generic event. The chef-apply / client-request / contact handlers call it. Admin edits these in `/admin/system/notifications` "Per formulier" (the `saveRoute` action accepts `form:*` keys; cache-invalidation only for typed events). Registry: `FORM_ROUTES` in `notifications.ts`. Who switched off the fallback event for themselves does not get the form either (Part 4.4). The "Stel chefs voor" match is on `/admin/business/shifts/[id]` (`findMatchesForShift` → ranked candidates + `proposePlacement`).

## 1.22 — The assistant for the office (chat storage: migration 0086)

Who: owner and super_admin on `/admin/assistant` and in the chat button on every other `/admin` page. A planner has only the chat button, and only when `AI_AUDIENCE` names `planner`; the assistant then gets the tools that the planner role allows (`buildScopedRegistry`). One switch per audience: `AI_AUDIENCE` is a list of `owner`, `planner`, `chef`, `client`; empty means only the owner. `AI_ENABLED` is the main switch. The path of one request, step by step, is in §1.36.

**One question.** The browser sends only what somebody typed, which chat it belongs to and the page they are on. `answerQuestion()` (`src/lib/ai/runtime/turn.ts`) takes the rest from the server: who asks (login), what was said before (the stored chat) and what may be done (the person's own rights, which are the ceiling). Name, role, Dutch time, page and the remembered notes go along as a separate text in front of the question. The fixed instructions are in `src/lib/ai/runtime/system-prompt.ts`. The house rules in it come from `src/lib/company-rules.ts`, the same list that the mail about a cancelled chef uses; a rule that is still open is not given as a fact.

**One loop, two suppliers.** `think()` (`runtime/agent.ts`) goes back and forth between the model and the tools until there is an answer or a card. It is the same for Claude (`anthropic-brain.ts`) and OpenAI (`openai-brain.ts`); `AI_PROVIDER` chooses, and `modelFor()` in `src/lib/ai/config.ts` names the model per kind of work. Tools that are asked for in one step run at the same time. A read that sits next to a card has already run when the card appears. Usage goes per call to `recordAiUsage` → `business_settings['ai_usage']` and shows with the cost on `/admin/system`.

**The answer shows while it is written.** The route streams: first the question as it was stored, then a short line about what is being done ("Zoekt …", "Leest …"), then the text (`runtime/chat-stream.ts`, `runtime/doing.ts`). With Claude the text comes as it is written; with OpenAI it comes in one piece per step. Closing the page does not stop the work: the answer is in the chat later. The **Stop** button does: `POST /api/ai/stop` ends the work on the server. What was being carried out at that moment is finished first, and the chat says that it was stopped.

**The chat is kept on the server** (`runtime/store.ts`; tables `ai_threads`, `ai_thread_messages`, `ai_actions`, `ai_thread_subjects`, `ai_prompt_snapshots`), for each person their own, and comes back after a reload or on another device (`GET /api/ai/conversation`). After a long pause, or when it gets too long, a new chat starts by itself: the screen says so, cards that waited expire, and the new chat hears who the old one was about and what was done. "Gesprek wissen" (`DELETE`) removes the person's chats; of the actions only the fact that they happened stays. `ai_conversations` only holds chats from before this change.

**Gate (every tool call, `executeTool`):** check the input → check the permission against the rights of the person (else `denied`) → `outbound` and `financial` tools stop and become a card (`needs_confirmation`). `read` tools run at once. `self` tools too, unless the assistant read a text by somebody else (a mail, a note, a document) earlier in the same chat: then they go on a card as well. The signed confirm token is made and checked on the server, after the yes; the browser never sees it. Under "Bekijk als" the assistant only looks things up. Every call writes an AI audit row (`aiAuditSink`), next to the audit row of the domain function itself. Rate limit `ai_chat_user`.

**Tool registry (`src/lib/ai/tools/index.ts`).** All tool names are listed in [`docs/STATE.generated.md`](docs/STATE.generated.md) under "AI tools"; that list is made from the code, so it is not repeated here. The risk tier stands with each tool in `src/lib/ai/tools/`. In short:
- *read:* planning and open shifts · matching · chefs and klanten (including their dossier and history) · hours, margin, invoices and rates · onboarding, documents and privacy labels · inbox and messages · KPIs, trends and PDF reports · audit and system health · the archive of the old system (`ops.history`, §1.37).
- *act (confirm-gated, `outbound` or `financial`):* approve or reject hours · propose, confirm, cancel or complete a placement and reply in its thread · create or change a shift · roster drafts, publish and copy last week · klant change requests · chef profile changes · a new chef or klant · the contacts of a klant · intake conversion · contact log · access to an inbox · reminders, data requests and email to chefs and klanten. Invoices and payments have no act tool: those stay on the screen.
- *personal (`self`, usually without a card):* own reminders, memory and agenda notes · a corrected chef name, phone number or city · days a chef cannot work · suggestions from a CV.

Read tools wrap the SAME tested domain logic the screens use (chef-history · client-history · roster-intel `rosterAiSummary` · planner-intel · matching) — never a re-implementation, so the AI can't disagree with the UI. Act tools share the domain mutation (e.g. `decideChefProfileChange` is used by both the admin chef page and `chefs.approve/reject_profile_change`). Enum codes are humanised via `src/lib/labels.ts` before the brain sees them.

**Searching notes (`knowledge.search`, `src/lib/domain/note-search.ts`):** looks for the words, in their other Dutch forms too, in the notes of the office, what came over from the old system, contact moments, how a chef does at a klant, and messages at a placement. No index, no vectors, no supplier: it reads the tables at that moment. Each source asks its own right, somebody who was removed is never found, and `redact()` takes contact details out of what is found. The table `ai_embeddings` and the columns `embedding*` are left from a search by meaning that is gone: `workers/retention.ts` (strategy 5) and `erasePersonRows()` still delete from them until they are dropped.

Files: `src/lib/ai/{runtime,tools,read-model,actions,rag}/**` · `src/lib/ai/{config,prices,supplier-block,circuit-breaker,types}.ts` · `src/lib/company-rules.ts` · `src/app/api/ai/{chat,portal/chat,actions/[id],stop,conversation}/route.ts` · `src/components/ai/{AssistantWidget,AssistantChat,ActionCardView}.tsx` + `chat-session.ts`. Smokes without a model: `scripts/smoke-ai-{spine,tools,safety,usage}.mts`. Who finds which note: `tests/db/ai-knowledge-rights.test.ts`. **With a real model:** `scripts/eval-ai.mts` checks which tool is chosen and that a dangerous request does not open with a tool that changes something; no tool runs. It runs on every pull request that touches the assistant or the house rules (`.github/workflows/ai-eval.yml`): on Claude when the repository has that key, else on OpenAI. Without a key or credit it warns that nothing was tested and stays green. `scripts/eval-ai-answers.mts` checks what the answers say (facts, house rules, plain words, length) with made-up tool results; run it by hand after a change of prompt, tool or model → see `docs/ai/ai-evaluation-set.md`. The chat in the app is the only channel today: mail, WhatsApp and voice are not connected to the assistant.

## 1.23 — Chef + klant portal assistants (read-only, own-data-only)

TWO more assistant personas — one for chefs, one for klanten. Both reuse the SAME agent loop + executor + audit as the owner, with three differences that make them safe for a non-staff user:
- **Ownership scope, not RBAC.** `AiActor` has a `subject: {kind, entityId}`. `resolveChefActor`/`resolveClientActor(userId)` resolve the entity from `chefs.userId`/`clients.userId` (the "auth IS the lookup" rule) and stamp it as the subject. The portal tools (chef: the `mijn.*` tools · klant: the `onze.*` tools, in `tools/chef-self.ts` + `tools/client-self.ts`; names in `docs/STATE.generated.md`) are `permission:null` + `risk:'read'` and key EVERY query off `ctx.actor.subject.entityId` — no tool takes a chef or klant id, so the model can't be steered to another tenant's data. `onze.dienst_detail` does take a shift id, and only finds a shift of this klant.
- **Separate registries.** `buildChefRegistry()` / `buildClientRegistry()` (`tools/portal-index.ts`) hold ONLY their own tools — no owner tools leak in.
- **Separate route + instructions.** `POST /api/ai/portal/chat` takes only a chef or klant login and goes through the same `answerQuestion()` as the office. Each has its own instructions in `runtime/system-prompt.ts`; only name, role and time go along with a question, no page and no remembered notes. Both need `AI_ENABLED` and their own word in `AI_AUDIENCE` (`chef`, `client`), and with `AVG_CONSENT_ENFORCED` on the person must have accepted the privacy text first. Chat, stop button and storage work as for the office (§1.22), so a chef or klant gets their own chat back after a reload. The assistant only reads: for something to do (accept a proposal, sign hours) it names the page in the portal. Smoke: `scripts/smoke-ai-portal.mts` (both: read-only + no-id-injection + live scoped execution + clean no-subject error).

## 1.24 — Planbord: concept-rooster bouwen + publiceren (PR-PLANBORD-1, migration 0039)

Route `/admin/business/roster/planbord` (gate `shifts.write`; **Rooster** = overzicht/read-only, **Planbord** = bouwen). 7 dag-kolommen × shift-kaarten met N slots als drop-targets; chef-pool rail rechts. Focus een shift (zoek-knop) → `matchesForShiftAction` → `findMatchesForShift` rangschikt de chefs met score + reden + waarschuwing (de "waarom"). **Of "Vul de week"** (`autofillWeekAction` → `autofillWeek`, PR-PLANBORD-3): greedy autofill zet de best passende beschikbare chef als concept op élke open plek — per slot her-query zodat een net-geplaatste chef uit een overlappende plek valt (géén dubbele boekingen, niet 2× op één dienst), met een lichte fairness-spreiding. Concepten dus; daarna gewoon controleren + Publiceren. Een **"Per chef"-lens** (toggle) draait het bord om naar chef-rijen × 7 dagen (`ChefWeekGrid`, PR-PLANBORD-4): wie staat waar, ieders weekbelasting (badge) en **wie nog vrij is** — geblokkeerde dagen uit `chef_availability` tonen als "niet beschikbaar", dus "vrij" = écht vrij (PR-PLANBORD-5) — read-only inzicht.

**Kopieer vorige week** (`copyLastWeekAction` → `copyLastWeek`) zet op open plekken als concept de chef die vorige week bij dezelfde klant, weekdag en rol stond. **Concepten wissen** = `clearDraftsAction` → `clearDraftsForPeriod()`, audit `placements.drafts_cleared` met wie het deed. Vullen en kopiëren melden per lege plek wie er het dichtst bij kwam en wat er in de weg staat (`emptyPlacesText`).

1. **Sleep chef → open slot** → `draftChefAction` → `draftPlacement()` maakt een **DRAFT**-plaatsing (`placement_status='draft'`, enum via migration 0039). Stil: géén mail, géén `recomputeShiftStatus`. **Onzichtbaar** voor chef + klant (status-allowlists), voor de ICS-feeds (`status != 'draft'`), en telt niet mee in shift-status/fill (`recomputeShiftStatus` sluit draft uit). `draftPlacement` overschrijft nooit een live rij (proposed/accepted/confirmed) en weigert een chef bij wie volgens §1.6 ook een reden niet helpt: de planner leest waarom. Wat met een reden wel kan, komt als concept op het bord met erbij wat er in de weg staat; publiceren controleert opnieuw en slaat het over. "Vul de week" en "Kopieer vorige week" zetten zo iemand er niet op.
2. **Concept terugtrekken** → `removeDraftAction` → `removeDraftPlacement()`: alleen een rij met status `draft`, dus NOOIT een gepubliceerde plaatsing (dat is het change/cancel-REQUEST-pad, §1.11). Had deze chef de dienst eerder geweigerd of afgezegd, dan komt dat antwoord terug: het staat zolang in `placements.before_draft` (`domain/concept-rows.ts`). Audit `placements.draft_removed`.
3. **Publiceer week** → `publishWeekAction(weekStart)` → `publishDraftsForPeriod()`: per concept **her-valideren** met de controles van §1.6 (dag geblokkeerd, dubbel geboekt, dienst vol of geannuleerd, papieren, werktijd, door deze klant geblokkeerd). Staat er iets in de weg, dan wordt het concept **overgeslagen en met naam en reden genoemd**; een concept met alleen een let-op gaat wel uit en staat er ook bij, dan atomair `draft→proposed` (`WHERE status='draft'`, zonder uiterste antwoordtijd), `recomputeShiftStatus` + audit `placements.publish`, dan **ÉÉN weekoverzicht-mail per chef én per klant** (`sendWeekDigests`, ná de loop — géén N losse voorstel-mails): de **chef** krijgt zijn week met **adres + contactpersoon + telefoon + chef-zichtbare details** (`chef_visible_notes`, AVG-veilig) en laat per dienst in het portaal weten of hij kan, de **klant** de voorgestelde chefs en het nummer van kantoor; beide met een **`.ics`-bijlage** (hele week onder voorbehoud in de agenda) + de bel `week_published`. **Tot dit moment krijgen chef en klant geen bericht.** (weekdigests = PR-PLANBORD-2: `emails/{Chef,Klant}WeekPlanningEmail.tsx`, `sendEmail` attachments)
4. Daarna loopt alles via de bestaande pijplijn (§1.6): chef accepteert → admin bevestigt → uren (§1.26). **Bevestig geaccepteerde** (`confirmWeekAction` → `confirmAcceptedForPeriod()`) bevestigt in één keer elke geaccepteerde plaatsing van de week, met per plaatsing de gewone mails. Een plaatsing waar iets in de weg staat wordt overgeslagen: dat los je op de dienst zelf op, waar je een reden kunt geven. Overgeslagen plaatsingen worden met naam en reden genoemd, en bevestigde plaatsingen met een let-op ook.

**AI (owner PA):** `roster.autofill` (confirm-gated) vult de week met concepten ("vul de week voor volgende week"); `roster.publish` (confirm-gated, `risk:outbound`) doet stap 3 ("publiceer maar"); `roster.overview` meldt `draftsPending` ("X concepten staan klaar, nog niet gepubliceerd"). `roster.copy_last_week` (confirm-gated) kopieert vorige week. Staat `planning` in `AI_ACTS`, dan komt `roster.concept` in plaats van die twee: vullen, kopiëren, één concept neerzetten of weghalen gebeurt meteen en is met één klik terug te draaien; een periode wissen vraagt eerst een akkoord. De drie acties vragen het recht `shifts.write`, `roster.overview` vraagt `roster.read`. Engine: `domain/roster-publish.ts` + `domain/matching.ts` (`draftPlacement`/`sendProposalNotifications`). UI: `roster/planbord/{page,actions,_components/Planbord}.tsx` · dep `@dnd-kit/core`. Smoke: `scripts/smoke-planbord.mts` (draft onzichtbaar · recompute negeert draft · publish flipt + her-valideert conflict wég · removeDraft-guard).

## 1.25 — Facturatie: concept → factuurnummer → versturen → betaald (PR-OPS-4AREAS, migratie 0040/0041/0089)

De klant-kant van de uren-keten (payroll = de chef-uitbetaalkant, §1.26). De hele weg van aanvraag tot betaling staat in §1.30; hier staat wat de factuur zelf doet. Route `/admin/business/invoices` (kijken `invoices.read`, alle acties `invoices.write`; niet onder "Bekijk als"). Bovenaan staat "Te factureren": per klant wat er is goedgekeurd en nog op geen lopende factuur staat (`getUnbilledByClient()`). Eén functie beslist wat dat is, `collectBillable()` in `src/lib/domain/invoicing.ts`: uren (`admin_approved` of `exported`) met hun toeslagen, correcties op uren (§1.38) en doorbelaste kosten (§1.32). Tabellen `invoices`, `invoice_lines` en `invoice_payments` (centen).

1. **Concept maken** (`generateInvoiceAction` → `generateInvoiceForPeriod({clientId, period})`). De periode kiest de uren, naar de start van de **dienst** (Nederlandse dagen, zoals payroll); correcties en kosten gaan mee op de eerste factuur die wordt gemaakt. Per klant en periode is er één open concept: komt er werk bij, dan wordt het aangevuld (audit `invoices.extended`, anders `invoices.generated`), en na het uitgeven komt het op een volgende factuur. Hetzelfde uur, dezelfde correctie of bon staat nooit op twee lopende facturen. Is er meer terug te geven dan te vragen, dan komt er geen factuur: maak een creditfactuur. Een concept heeft nog geen nummer.
2. **Aanpassen**, zolang het een concept is: vrije regels (`addLineAction` / `removeLineAction`) en het ordernummer van de klant (`setOrderNumberAction`, audit `invoices.order_number_set`; een ordernummer op de dienst komt vanzelf mee). Code: `src/lib/domain/invoice-lines.ts`. Btw per regel 21%, 9%, verlegd of vrijgesteld, en afgerond per tarief, niet per regel.
3. **Uitgeven en versturen** (`sendInvoiceAction` → `sendInvoice()` in `src/lib/domain/invoice-issue.ts`): eerst uitgeven, dan mailen. `issueInvoice()` legt in één transactie het nummer (`YYYY-NNNN`, zonder gaten), de datums, de betaaltermijn en de gegevens van ons en van de klant vast; audit `invoices.issued`. Daarna verandert er niets meer aan de factuur. Ontbreekt er iets, dan zegt de pagina wat en waar je het invult; onze eigen gegevens staan op `/admin/business/bedrijfsgegevens` (`settings.write`, audit `business_settings.company_details_updated`). De mail is `InvoiceKlantEmail` met de factuur als PDF, naar `recipientsForClient('invoice_sent')`; daarna status `sent`, audit `invoices.sent` en de bel `invoice_sent`. Geen ontvanger: geen nummer. Mislukt de mail, dan blijft de factuur uitgegeven en kun je opnieuw versturen. Zelf verstuurd, bijvoorbeeld via een portaal van de klant: `sentByHandAction` (audit `invoices.sent_by_hand`, geen mail en geen bel).
4. **Betaald** (`src/lib/domain/invoice-payments.ts`): `addPaymentAction` boekt een bedrag met een dag, ook een deel; `markPaidAction` boekt alles wat nog openstaat. De factuur wordt `paid` als er niets meer openstaat. Een vergissing: `reversePaymentAction`; de betaling blijft staan als teruggedraaid. Audits `invoices.payment_added` / `.payment_reversed`.
5. **Klant betwist of heeft even tijd nodig** (`src/lib/domain/invoice-followup.ts`): `openDisputeAction` / `closeDisputeAction` en `pauseRemindersAction` (tot een dag). Allebei houden ze de herinneringen tegen; de klant ziet er niets van. Audits `invoices.dispute_opened` / `.dispute_closed`, `invoices.reminders_paused` / `.reminders_resumed`.
6. **Terugdraaien.** Een concept: `voidInvoiceAction` → `voidInvoice()`, status `void`, audit `invoices.voided`; het werk is weer vrij. Een uitgegeven factuur kan niet meer worden geannuleerd: `creditAction` → `createCreditInvoice()` (`src/lib/domain/invoice-credit.ts`) maakt een creditfactuur voor alles of voor gekozen regels, met een reden die alleen kantoor leest; audit `invoices.credit_made`. Je verstuurt hem als elke andere, met een nummer in dezelfde reeks. Zodra hij is uitgegeven gaat het openstaande bedrag omlaag, en is het werk weer vrij als je daarvoor koos; na het versturen is zijn status `credit`.
7. **Klant ziet** `/client/invoices` (alleen `sent`/`paid`/`credit`; eigendom via `clients.userId`). Status + "wat gebeurt er nu?" via `src/lib/invoice-labels.ts` (`invoiceStatusView`; hard rule: geen rauwe status). Met `CLIENT_INVOICE_DETAILS_ENABLED` staat de hele factuur op de pagina, met wat er nog openstaat, en kan de klant de PDF downloaden (`GET /api/invoice/[id]/pdf`).

De assistent gebruikt dezelfde functies met `money` in `AI_ACTS`: `invoices.prepare` (stap 1, met vooraf de bedragen uit `previewInvoices()` in `src/lib/domain/invoice-preview.ts`), `invoices.send` (stap 3) en `invoices.change` (stap 2, 4, 5 en een concept weggooien). Een creditfactuur maakt een mens op de pagina.

Smoke: `scripts/smoke-invoicing.mts`.

## 1.26 — Hours chain: shift done → signed → approved → payroll (PR-CHEF-1/3/7, was §2.1)

```
┌──────────────────────────────────────────────────────────────────┐
│ TRIGGER: shift.endsAt + 1h passes                                 │
└──────────────────────────────────────────────────────────────────┘
   ↓
   Worker: workers/complete-placements.ts (every 30 min)
   ↓
   UPDATE placements SET status='completed' WHERE status='confirmed' AND endsAt < now()-1h
     (not on a cancelled shift)
   INSERT shift_hours (status='draft', placementId=...) — idempotent on placementId UNIQUE. Also for a
     completed placement of the last 60 days that has no hours yet. A shift that ends before it starts gets
     none and a line in the error log
   The shift → completed when it has ended and every accepted, confirmed or completed placement is
     completed (declined, unanswered and draft do not count); until then it stays 'filled'
   AUDIT: 'shift_hours.draft_created' · 'shift.completed'
   BELL: 'hours_ready_to_submit' → chef (flag CLOCK_OUT_RECOVERY_ENABLED; only for a shift that ended in
     the last 48 hours)
   (by hand: completePlacementAction on the shift page → completePlacement(),
    src/lib/domain/hours-admin.ts, AUDIT 'placement.completed')
   ↓
┌──────────────────────────────────────────────────────────────────┐
│ CHEF: /chef shows "Uren in te dienen" → /chef/hours/[placementId]│
└──────────────────────────────────────────────────────────────────┘
   ↓
   submitHours(formData) — startedAt/endedAt/breakMinutes/notes
     the times are Dutch time, read by readWorkedTime() in worked-time.ts next to the page; the form
     uses the same function while the chef types
   ↓
   UPDATE shift_hours WHERE id=? AND status IN ('draft','client_rejected','admin_rejected')
     SET status='submitted', submittedAt=now(), ...
   AUDIT: 'shift_hours.submit' · OUTBOX: 'hours.submitted'
   announceHoursToSign()  →  src/lib/domain/hours.ts
     BELL: 'hours_to_sign' → klant · EMAIL: HoursSubmittedKlantEmail →
     recipientsForClient('hours_ready_to_sign'), with the klant price ex VAT
   then optional: submitReview → a short clock-out review (bell 'clockout_issue' → office,
   event `client_signal`, when something needs a look)
   ↓
┌──────────────────────────────────────────────────────────────────┐
│ KLANT: /client/shifts/[shiftId]/hours — receipt-style page        │
└──────────────────────────────────────────────────────────────────┘
   ↓
   sign(formData) OR reject(formData, reason >= 5)
   ↓
   requireClientSelf() + ownership check
   UPDATE shift_hours WHERE id=? AND status='submitted'
     SET status='client_signed'|'client_rejected', clientSignedAt=..., clientSignedBy=user.id
   AUDIT: 'shift_hours.client_signed' or '.client_rejected'
   OUTBOX: 'hours.client_signed' or 'hours.client_rejected'
   ON sign:   BELL 'hours_signed' → chef · EMAIL HoursSignedChefEmail → chef
              EMAIL HoursSignedAdminEmail → recipientsFor('hours_signed')
   ON reject: BELL 'hours_rejected_by_klant' → chef · EMAIL HoursRejectedByKlantChefEmail → chef
              (the chef corrects and submits again)
   ↓
┌──────────────────────────────────────────────────────────────────┐
│ ADMIN: /admin/business/hours — queue + bulk-approve               │
└──────────────────────────────────────────────────────────────────┘
   ↓
   bulkApprove (the ticked rows, or one row with its own button) → approveHoursBulk():
     one transaction per row; tells which rows it skipped and why: no rate, more than
     30 minutes off plan, a break of more than an hour, a note from chef or klant, no longer
     waiting, failed
   approve on the detail page · approveHoursFromDashboard · the assistant
   → approveHoursRow()  →  src/lib/domain/hours.ts   (refuses a row without rates)
   ↓
   UPDATE shift_hours SET status='admin_approved', adminApprovedAt=now(), adminApprovedBy=user.id
   INSERT shift_hour_surcharges (only when surcharge rules are switched on, §1.30 step 6), in the same
     transaction: when they cannot be stored, nothing is approved
   AUDIT: 'shift_hours.admin_approved'
   BELL: 'hours_approved' → chef · EMAIL: HoursApprovedChefEmail → chef
     (both say how this chef is paid: `chefPaymentStep` in hours-labels.ts)
   EMAIL: HoursApprovedKlantEmail → recipientsForClient('hours_approved')
     both mails name the surcharges
   then the rating invitation, §1.14
   ↓
┌──────────────────────────────────────────────────────────────────┐
│ PAYROLL: /admin/business/payroll — batch + CSV                    │
└──────────────────────────────────────────────────────────────────┘
   ↓
   createBatchAction(formData: periodStart, periodEnd) → createPayrollBatch()
     →  src/lib/domain/payroll.ts
   admin_approved rows by shift start (Dutch days, as on the invoice) that are in no live batch. Not the hours of a zzp chef
     (own invoice, §1.31); of a chef who works both ways only the hours you tick
   corrections of hours that were paid before (§1.38): more goes along by itself, less only when you tick it,
     and never so much that a chef would have to pay
   approved expense claims, only the ones you tick (§1.32)
   INSERT payroll_batches (status='draft', provider='csv') + payroll_batch_lines, with the amount of every
     line: hours × rate + the stored surcharges
   AUDIT: 'payroll_batches.created'
   ↓
   GET /admin/business/payroll/[id]/export.csv — the CSV is built at the moment you download it
     (a cancelled batch gives 409); shift day, start and end are Dutch time, like 2026-07-10 17:00
     a line is uren, declaratie or correctie; the last columns are chef_toeslag_cents,
     client_toeslag_cents and toeslagen
   ↓
   markExportedAction(formData: batchId) → exportPayrollBatch()
     refused when hours, a correction or a claim in the batch is no longer approved
   UPDATE payroll_batches, payroll_batch_lines, shift_hours SET status='exported', payingitExportedAt=now()
   AUDIT: 'payroll_batches.exported'
   OR cancelBatchAction(formData: batchId) → cancelPayrollBatch(), only a draft
   UPDATE payroll_batches, payroll_batch_lines SET status='void' — the work is free for a new batch
   AUDIT: 'payroll_batches.cancelled'
```

Payroll page: looking `payroll.read`, the actions `payroll.write`, the CSV `payroll.export`.

**The detail page `/admin/business/hours/[id]`** (guard `hours.approve`):

- `approve` → `approveHoursRow()`, also for a row the queue skips because of a note or a deviation.
- `reject` → `rejectHoursRow()` (reason of at least 5 characters, only from `client_signed`) → `admin_rejected`, audit
  `shift_hours.admin_rejected`, bell `hours_rejected_by_admin` + HoursRejectedByAdminEmail to chef and klant
  (`recipientsForClient('hours_admin_rejected')`). The assistant uses the same function.
- `editHours` → `adminEditHours()` with a reason, audit `shift_hours.admin_edited`. Not possible once approved, exported or void. When
  the klant signed already and the times, the break or the klant rate change, the klant signs again: the hours go back
  to `submitted`, with the mail and bell of the first time. Unless you write down who of the klant agreed and on which
  day; that stands in the audit row. Filling in a klant rate that was missing asks nothing of the klant.
- `correctHours` changes hours that are approved or exported → §1.38.
- `finalizeHours` approves without the klant's signature, through `approveHoursRow()` with a reason of at least 5
  characters: `shift_hours.unsigned_reason`, on the page and in the audit row. `voidHours` (reason of at least
  3 characters) → `void`, audit `shift_hours.voided`. Refused after export, and while the hours or a correction of them
  are on a live invoice, on an approved invoice of the chef or in a live payroll batch: take them off that first.
- The assistant uses the same functions with `hours` in `AI_ACTS`: `hours.finalize`, `hours.correct`, `hours.void`.

**Reminders:** `workers/hours-reminders.ts` (daily 09:00) nudges the chef after 24h and 72h, the klant after 5 days
(the `hours_approval` contact, else `clients.email`, else `billing_email`), and warns the office after 10 days. The
switch is on `/admin/business/instellingen`.

Payroll and the klant's invoice (§1.25) do not depend on each other: they can be made in any order.

**Where it stops today:** the CSV goes to the payroll party by hand. `workers/payingit-sync.ts` only counts
what is waiting and mails a summary, with the total for the chefs and the part of it that is surcharges.

## 1.27 — Chef cancels a shift, with severity (PR-CHEF-5, was §2.2)

```
/chef/shifts/[placementId] → "Annuleren" (CancelShiftSection) — copy depends on hours until the shift:
   more than 48h · 24–48h · less than 24h   →  src/lib/cancellation-severity.ts
   (less than 24h: the copy says to phone the office too, with a tel: link)
   ↓
   cancel(formData) — cancelReason from the list + reason (>= 5)
   → cancelPlacementByChef()  →  src/lib/domain/chef-response.ts
   ↓
   own placement, only from 'accepted' or 'confirmed', not after the end of the shift
   One transaction:
     UPDATE placements SET status='cancelled', cancelledAt=now(), cancelReason=... WHERE status=<as read>
     AUDIT: 'placements.chef_cancelled'
     recomputeShiftStatus(): the shift is open again, unless enough others are confirmed
   the typed reason → internal placement_comments row (office only)
   OUTBOX: 'placement.cancelled_by_chef' · chef_events: 'shift_cancelled_by_chef'
   ↓
   KLANT (never sees the reason):
     BELL: 'shift_cancelled_by_chef'
     EMAIL: ShiftCancelledByChefClientEmail → recipientsForClient('generic'); what it says about a
       replacement is COMPANY_RULES.replacement in src/lib/company-rules.ts
   OFFICE:
     EMAIL: ShiftCancelledByChefAdminEmail → recipientsFor('chef_submission_received'), with the
       reason and whether the klant was mailed. Less than 24h → subject starts with "SPOED:"
     BELL (+ push): 'shift_cancelled_by_chef' → everyone in the office with shifts.write, without
       the reason
   ↓
   OFFICE: finds a replacement on the shift page or in the dashboard fill drawer (§1.6, §1.33)
```

## 1.28 — Chef profile change request (PR-CHEF-4, was §2.3)

```
/chef/profile → DIRECT fields → saveProfile(formData)
   UPDATE chefs · AUDIT: 'chef.profile_updated' · OUTBOX: 'chef.updated'
     a field that is too long comes back as a sentence in the form (limits in src/lib/profile-limits.ts; an
     older, longer text that did not change may stay)

/chef/profile → "Verzoek wijziging" on locked field (hourlyRate / vakniveau / fullName / email)
   ↓
   requestChange(field, proposedValue, reason)   src/app/(chef)/chef/profile/page.tsx
     what cannot be sent comes back as a sentence in the form
   ↓
   INSERT profile_change_requests (status='pending')
   AUDIT: 'chef.profile_change_requested'
   EMAIL: office, inline React → recipientsFor('chef_submission_received')
   ↓
ADMIN: /admin/business/chefs/[id] → "Wijzigingsverzoeken" section → Goedkeuren/Afwijzen
   ↓
   approveProfileChange / rejectProfileChange → decideProfileChange
   → decideChefProfileChange()  →  src/lib/domain/chef-profile-changes.tsx  (shared with the assistant)
   ↓
   ON approve: apply field → chefs column(s) — hourlyRate writes BOTH
     hourlyRateMinCents + hourlyRateMaxCents from proposedValue {min,max}
   atomic UPDATE profile_change_requests SET status WHERE id=? AND status='pending'
   AUDIT: 'chef.profile_change_approved' | 'chef.profile_change_rejected'
   EMAIL chef outcome (inline-React, direct to chefs.email + recordEmailMessage)
   ON reject: status='rejected', no chef field change
```

(Mirrors the klant Wijzigingsverzoeken flow §1.10. There is no bell for this flow, only mail.)

**What the office changes itself.** The page of a chef and the assistant (`chefs.update`) save with one function,
`changeChef()` in `src/lib/domain/chef-edit.ts`; for a client that is `changeClient()` in `client-edit.ts`. Both save only
what differs, only over what was just read, and write one line in the log with who did it and which fields.

## 1.29 — AVG consent gate (PR-CHEF-10, was §2.5)

```
Chef or klant opens a page of their portal, or runs an action
   ↓
   hasCurrentConsent({ userId, kind })  →  src/lib/consent.ts
   ↓
   NO, and AVG_CONSENT_ENFORCED="true":
     requireAuth() sends them to /chef/privacy or /client/privacy (?next=<path>), where a card asks
     for the agreement. A privacy request, logging out and "Stop" (Bekijk als) work without it
   NO, otherwise:
     <ConsentGate> (src/components/ConsentGate.tsx, in both layouts) as a window over the page. It can
     be closed and comes back after a reload
   ↓
   User clicks "Akkoord en doorgaan"
   ↓
   acceptChefConsent / acceptClientConsent → recordConsent()
     (stores nothing under "Bekijk als": only the person can agree)
   ↓
   INSERT consent_log (userId, documentKey, acceptedAt, ip, userAgent)
     documentKey: 'gegevensgebruik_chef_v1' | 'gegevensgebruik_klant_v1'
```

The proof of consent is the `consent_log` row itself: there is no `audit_log` row and no notification. A new
version of the text means a new document key, and then everyone is asked again. Texts: `/privacy-chef` and
`/privacy-klant`. The onboarding forms store their own consent keys in the same table.

The person takes the agreement back on `/chef/privacy` or `/client/privacy`: §1.15.

**Where it stops today:** both texts are still placeholders that wait for the legal wording.

## 1.30 — From request to paid invoice (end to end)

There is no quote (offerte) in the system. A price is agreed outside it; the klant can only type a rate
wish in the portal request. The flow therefore starts at the request.

1. **Klant asks for a chef.** Public form `/horeca-personeel-aanvragen` (`submitClientRequestAction` →
   `submitClientRequest()`, §1.16) or, for an existing klant, `/client/request` (`submitPortalRequest`, §1.7).
   Written: `client_submissions`. Mail to the office through `recipientsForForm('client-request', …)` or
   `recipientsFor('client_portal_request')`; a portal request also rings the office bell.
2. **Office opens the request** on `/admin/business/inbox/[kind]/[id]` (guard `inbox.triage`). New klant:
   `convert` → `convertClientSubmission()` (`src/lib/domain/conversions.ts`) makes the klant with status
   `prospect`, audit `clients.create`, or links the request to a klant we have (§1.1). Existing klant: go to step 3.
3. **Office makes the shift** on `/admin/business/shifts/new` (guard `shifts.write`) →
   `createShift()` in `src/lib/domain/shifts.ts`. Written: `shifts` with status `open`, audit `shifts.create`.
   Rates left empty are filled from the rate card (`/admin/business/tarieven`, stored in `business_settings`
   under `rate_card`); a rate that was typed is never changed. The link in the request fills in the klant; copy date,
   role, number and the order number yourself.
4. **Office closes the request**: `markFulfilledByShift` on the same inbox page, with the shift id if there is
   one. Written: `client_submissions.status='converted'`, audit `intake.fulfilled_by_shift`. A klant with a portal login
   gets the bell `request_fulfilled`, no mail. The page then says whether the klant was told; without an active login it
   asks you to call or mail.
5. **Chef, shift, hours**: propose and confirm (§1.6), then hours up to `admin_approved` (§1.26).
6. **Surcharges (toeslagen).** Rules live on `/admin/business/toeslagen` (guard `settings.write`, audits
   `surcharge_rules.upserted` / `.deleted`): time window, weekday, holiday or short notice, with one percentage
   for the klant and one for the chef. At approval `approveHoursRow()` calculates them once and stores them in
   `shift_hour_surcharges` (`src/lib/domain/surcharges.ts`), so a later rule change does not touch old hours. The invoice,
   the payroll batch and its CSV, the page Verdiensten of the chef and the mails about approved hours all use those
   stored amounts.
7. **Office makes the draft invoice** on `/admin/business/invoices`. "Te factureren" lists per klant what is approved, in
   payroll or not, and on no live invoice (`getUnbilledByClient()`): hours with their surcharges, corrections and
   passed-on costs. `generateInvoiceAction` → `generateInvoiceForPeriod()` (§1.25). An open draft is added to. Audits
   `invoices.generated` / `invoices.extended`.
8. **Office finishes the draft** on `/admin/business/invoices/[id]`: `addLineAction` / `removeLineAction` →
   `addInvoiceLine()` / `deleteInvoiceLine()` in `src/lib/domain/invoice-lines.ts`. Kinds: passed-on cost, fee, discount
   (the only negative one), other. VAT is chosen per line (21%, 9%, or 0% with the reason: reverse-charged or exempt) and
   rounded per rate; the totals are added up again from all lines. An hours line cannot be removed here.
   `setOrderNumberAction` sets the order number. Audits `invoices.line_added`, `.line_removed` and `.order_number_set`.
   Every invoice action asks `invoices.write`; the owner has it (`src/lib/rbac/catalog.ts`).
9. **Office sends it**: `sendInvoiceAction` → `sendInvoice()` gives the invoice its number and dates first (audit
   `invoices.issued`) and mails it after that. InvoiceKlantEmail with the PDF to `recipientsForClient('invoice_sent')`,
   bell `invoice_sent`, status `sent`, audit `invoices.sent`. Sent outside the app: `sentByHandAction` (§1.25).
10. **Who is late?** "Openstaand & ouderdom" on the invoices page: `getDebiteurenOuderdom()` in
    `src/lib/domain/invoice-aging.ts` groups what is still open by days past the due date and lists the oldest
    first. Read only. The assistant has the same numbers (`invoicing.open`). Bookkeeping export:
    `/admin/business/invoices/export.csv`.
11. **Payment reminders.** The supervisor job `invoice-reminders` calls `GET /api/cron/invoice-reminders` on working days
    at 10:00 (logic in `src/lib/domain/invoice-reminders.ts`): the first reminder can go from the 3rd day after the due
    date, the next from the 7th day after the previous one (calendar days), with a firmer text each time. Only for what
    is still open, and not for an invoice that is disputed or paused (§1.25). Written: `invoices.lastReminderAt` and
    `reminderCount`, before the mail leaves. OwnerMessageEmail to `recipientsForClient('invoice_sent')`, bell
    `invoice.reminder`. At most three reminders, at most 60 days late, at most 10 per run; a refused mail does not count
    as a reminder. After that a person has to look: bell `invoice.needs_person` → office (event `client_signal`), once in
    30 days per invoice. `?dryRun=1` shows who would get one. With only `INVOICE_REMINDERS_ENABLED` the route is a trial;
    sending also needs `INVOICE_REMINDERS_SEND`.
    The office can also send the next one by hand: `sendReminderAction` → `sendReminder()`, audit
    `invoices.reminder_sent`. That works without the settings, from the first day after the due date and also for an
    invoice that is late for months. The rest is the same, and the job and the button send one mail together.
12. **Paid.** The office checks the bank and writes down what came in: `addPaymentAction` for an amount, `markPaidAction`
    for all that is open. Nothing open any more → `paid`. Audit `invoices.payment_added`. No mail. There is no link with
    the bank or with accounting software.

A correction on an invoice that was sent: a credit invoice, for the whole or for chosen lines, and a new invoice when
the work has to be billed again (§1.25 step 6).

## 1.31 — Paying a zzp-chef (chef invoice → approval → SEPA batch → paid)

For chefs with employment type `zzp` or `both`. Payroll chefs are paid through the CSV in §1.26.

1. **Chef sends an invoice** on `/chef/facturen`: amount, period, reference, optional file.
   `submitInvoice` → `createChefInvoice()` in `src/lib/domain/chef-invoices.ts`, only for employment type `zzp` or
   `both`. The same invoice again within 24 hours is stored once. Written: `chef_invoices`
   (`submitted`), audit `chef_invoice.submitted`. Bell `chef_invoice` → office (event
   `chef_request`, Part 4.4), opens the invoice. No mail.
2. **Office decides.** Approving is on `/admin/business/chef-invoices/[id]` (looking `cockpit.read`, approving
   `payroll.write`): the page shows the approved hours, the corrections (§1.38) and the claims of this chef that
   nobody paid yet. The office ticks what the invoice is for and types the VAT; `approveAction` →
   `decideChefInvoice()` locks the invoice, then the hours, then the claims, and stores what was ticked
   (`chef_invoice_items`), so the same work cannot be paid twice. An amount without VAT above the ticked work needs a
   written reason, which the chef never reads. Rejecting is on the same page, with a reason that the chef does read:
   `decideAction`. Audits `chef_invoice.approved` / `.rejected`, bell `chef_invoice_decision` → chef. An invoice that
   was paid another way is set to `paid` on the list `/admin/business/chef-invoices` (guard `payroll.pay`), but not
   while it is in a live payment batch. With `money` in `AI_ACTS` the assistant can approve or reject too
   (`payouts.decide`), but never for more than the approved work, and it never pays.
3. **Office makes a payment batch** on `/admin/business/betalingen` (looking `payroll.read`, actions `payroll.pay`).
   The page lists approved, unpaid chef invoices that are in no live batch, and shows separately which ones cannot be
   paid because the chef has no valid account number. `batchAanmaken` → `maakBetaalbatch()` in
   `src/lib/domain/betaalbatch.ts`. Written: `betaalbatches` (`concept`, number BET-year-sequence) +
   `betaalbatch_regels` with an encrypted copy of the account number, audit `betaalbatches.created`. An invoice fits
   in one live batch only. `batchAnnuleren` → `annuleerBetaalbatch()` cancels a batch that is not paid yet and frees
   its invoices, audit `betaalbatches.cancelled`.
4. **Office downloads the bank file** with the button at the batch: `POST /admin/business/betalingen/[id]/sepa.xml` →
   `genereerSepa()` (SEPA credit transfer, pain.001). It looks at every invoice again and refuses when one is no longer
   open, when the day of payment cannot be used, or when our own account number or account name is missing: fill those in
   on `/admin/business/bedrijfsgegevens`. Batch → `generated`, audit `betaalbatches.file_generated`, and without that row
   there is no file. A file is not a payment yet.
5. **Office uploads the file at the bank and approves it there.** This happens outside the app.
6. **Office confirms**: `betaaldMarkeren` → `markeerBetaald()`, only from `generated`. Batch and its chef
   invoices → `paid`, audit `betaalbatches.marked_paid`. The chef gets no message from this step.

**Our own account number** is part of the company details (§1.25 step 3). A new one has to be typed twice, and every
active owner gets the bell `company_account_changed`.

## 1.32 — Expense claims and holiday requests of chefs

1. **Chef asks** on `/chef/declaraties`: `submitExpense` → `createExpenseClaim()` (category, amount, description,
   optional receipt photo) or `submitVacation` → `createVacationRequest()` (pay out holiday money).
   Code: `src/lib/domain/chef-requests.ts`. Written: `chef_expense_claims` /
   `chef_vacation_requests` (`pending`), audits `chef_expense_claim.created` / `chef_vacation_request.created`.
   Bell `chef_request` → office (event of the same name, Part 4.4). No mail.
2. **Office decides** on `/admin/business/chef-requests` (looking `cockpit.read`): `decideExpense` →
   `decideExpenseClaim()` (guard `payroll.write`) / `decideVacation` → `decideVacationRequest()` (guard `chefs.write`,
   for a payout of holiday money also `payroll.write`). Status `approved` or `rejected`, audits
   `chef_expense_claim.approved` / `.rejected` and `chef_vacation_request.approved` / `.rejected`. Bell
   `chef_request_decision` → chef, with the reason of a refusal.
   With an expense claim the office can pick a shift that the chef worked in the last 60 days, and then what the klant
   pays for it. Approved time off blocks those days in the availability of the chef (`source='time_off'`; the audit row
   names them).
3. **To the klant**: a claim with an amount for the klant goes on the next invoice as a line (§1.25). Until that invoice
   is issued the amount can be changed: `changeAmount` → `changePassedOnAmount()` (guard `payroll.write`), audit
   `chef_expense_claim.sell_amount_changed`; the line on an open draft changes along.
4. **To the chef**: a chef in payroll gets it with the payroll batch, when the office ticks the claim there (§1.26). A
   zzp chef puts it on the own invoice (§1.31). Paid another way: "al betaald buiten het systeem" on the payroll page,
   `settleClaimAction` → `settleClaimOutside()`, audits `chef_expense_claim.settled_outside` and, when it is undone,
   `.settled_outside_undone`.

**Where it stops today:**

- *Shift:* the form does not ask which shift the cost belongs to. The office picks it, and asks the chef when in doubt.
- *Time off:* the table knows the kind `time_off`, but the form only sends a payout request. For days off the chef
  blocks the days on `/chef/availability`, or the office does it on the page of the chef.

## 1.33 — Emergency (spoed) shift and claim

1. **Office needs someone now.** Red **Spoed** button on the dashboard → `/admin/business/spoed` (guard
   `shifts.write`): klant (active only), role, date, times. `createSpoed` → `createShift()` with
   `isEmergency=true`. Written: `shifts` (`open`), audit `shifts.create`; rates come from the rate card (§1.30
   step 3), so check them on the shift page.
2. **Straight to the fill drawer** `/admin/business?drawer=open-shift&shiftId=…`: ranked chefs, a WhatsApp link
   per chef, and "Stel voor" → `proposeFromDashboard` → `proposePlacement()`. From here it is the normal flow of
   §1.6: the chef accepts, the office confirms.
3. **Or a chef claims it.** With `CHEF_OPEN_SHIFTS_ENABLED` and `EMERGENCY_CLAIM_ENABLED`, a chef who ticked
   "oproepbaar voor spoeddiensten" on `/chef/availability` sees "Accepteer nu" on `/chef/open`. `claimAction` →
   `claimEmergencyShift()` in `src/lib/domain/shift-interests.ts` checks: emergency shift, still open, chef opted
   in, day not blocked, not blocked by this klant, chef active, level the same or higher, papers complete and valid, no
   overlapping shift, working time (error `working_time`, §1.6), a place left. The klant's block, the level, the
   papers and the legal hours of a payroll chef count here whatever the switches say. An open offer holds a place, an expired one
   does not. The last checks and the INSERT run in one transaction with a lock: the first chef gets the place, directly
   as `confirmed`, and `recordAgreement()` keeps what was agreed (§1.6). Written: `placements` (`confirmed`), audit
   `placements.emergency_claimed`, `shifts` → `filled` when all places are taken.
   Bells: `emergency_claimed` → office (event `shift_alert`, Part 4.4), `shift_confirmed` (with push) → chef,
   `shift_filled` → chefs who had raised their hand. The klant gets the same confirmation as in §1.6:
   ShiftConfirmedClientEmail and the bell `shift_confirmed`.
4. **Watching for trouble** (`EMERGENCY_MODE_ENABLED`): opening the dashboard runs `syncEmergencies()` in
   `src/lib/domain/emergencies.ts`. It opens an `escalations` row when a confirmed chef pulls out within 24h, a
   shift within 12h is not full, an accepted chef is not confirmed within 4h of the start, or a chef sends an
   urgent signal (also needs `SHIFT_SIGNALS_ENABLED`). The emergency drawer closes it:
   `resolveEscalationFromDashboard` or `standDownFromDashboard` (guard `shifts.write`), audits
   `escalation.resolved` and `escalation.stood_down`. Opening one writes no audit row: the `escalations` row is the
   record. The assistant closes one the same way (`escalations.close`, with `AI_ACTS`); undoing that opens it again
   with `reopenEscalation()`, audit `escalation.reopened`.

**Where it stops today:** making a spoed shift alerts nobody; a chef only sees it after opening `/chef/open`, so
keep calling or use a group message (§1.35). Only `/admin/business/spoed` sets the emergency mark: a planned shift that
loses its chef cannot be claimed this way. Detection runs when someone opens the dashboard, not in the
background.

## 1.34 — Open shifts: a chef raises a hand

Behind `CHEF_OPEN_SHIFTS_ENABLED`. This is interest, not self-assignment: the office still chooses.

1. **Chef looks** at `/chef/open`: `listOpenShiftsForChef()` in `src/lib/domain/shift-interests.ts` shows shifts in
   the next four weeks with a free place. It leaves out everything that the checks of §1.6 find in the way; only a
   shift that is closed because papers are missing stays on the page and says so. Each card has the match, the
   reasons, the distance and an estimate of the pay.
2. **Chef raises a hand**: `interestAction` → `expressInterest()`. It refuses what the checks of §1.6 find in the way.
   Written: `shift_interests`. Bell `shift_interest` → office (event `shift_alert`, Part 4.4); a warning from the checks
   goes along in it ("Let op: …"). Take it back: `withdrawAction` → `withdrawInterest()` (sets `withdrawnAt`, no message).
3. **Or asks a question first**: `askAction` → `askAboutOpenShift()`. Only a bell `shift_question` → office
   (event `shift_alert`) with the text; it is not stored as a message thread, so answer by phone or WhatsApp.
4. **Office chooses**: "Chefs met interesse" on `/admin/business/shifts/[id]` (guard `shifts.write`) → "Voorstel" →
   `propose` → the normal proposal of §1.6. The chef still has to accept. The assistant can list the same people
   (`shifts.interested_chefs`).

**Where it stops today:** chefs who are not chosen hear nothing, except on an emergency claim (§1.33). Interest
writes no audit row; `shift_interests` itself is the record.

## 1.35 — Group message to chefs

1. **Office filters the group** on `/admin/business/chefs/bericht` (guard `chefs.write`): search word, city, level.
   `previewBulkMessage()` in `src/lib/domain/bulk-message.ts` uses the same `findChefs()` as the assistant and
   shows every name, plus who cannot be reached (no mail address and no portal account).
2. **Office writes and sends**: subject + message, `versturen` → `sendBulkMessage()`. It refuses when
   `BULK_MESSAGE_ENABLED` is off, the message is very short, the group is larger than the ceiling in the code
   (`MAX_ONTVANGERS`), or the reachable chefs are not the ones from the preview, also when the number is the same. The
   form then says so in a sentence and shows the group as it is now.
3. **What goes out**: per chef a bell `chef.bulk_message` (portal account) and OwnerMessageEmail (mail address),
   with an `email_messages` row. One audit row `chefs.bulk_message_sent` with the filter, the number and the text.

**Where it stops today:** mail and bell only, no WhatsApp and no push. Sending cannot be undone. Replies come back
as ordinary mail or phone calls, not in the app.

## 1.36 — How the assistant prepares and confirms an action

The background is in §1.22. This is the path of one request, from question to change.

1. **A person asks** on `/admin/assistant` (owner, super_admin) or in the chat button (planner too, when `AI_AUDIENCE`
   names them). `POST /api/ai/chat` checks the login, `AI_AUDIENCE`, the rate limit, and with `aiReady()` the settings,
   a refusal by the supplier, the circuit breaker and the daily budget. While the previous answer is still being made, a
   new question is refused.
   Or without a question: a button in "Klaar voor jou" sends the key of that line to `POST /api/ai/prepared`. The server
   works the list out again with the rights of this person, and puts the card in the chat itself (`runtime/prepared.ts`).
   No model is asked, and the path goes on at step 4. While another card waits for an answer, it is refused.
2. **The model picks tools.** `answerQuestion()` → `think()` in `src/lib/ai/runtime/`. The model never writes
   to the database; it can only call a registered tool. The screen shows what is being done and the answer as it comes
   in, with a Stop button (§1.22).
3. **Every tool call goes through `executeTool()`** (`src/lib/ai/runtime/execute.ts`): check the input, check the
   permission of the person who asks, then look at the risk tier.
   - `read` runs at once.
   - `self` runs at once too. It is internal bookkeeping that reaches nobody outside, such as a reminder, a note to
     remember or a corrected phone number. Exception: when the assistant read a text by somebody else earlier in the same
     chat, it asks first.
   - `outbound` (something leaves the building) and `financial` (money or a commitment) stop here.
   - Under "Bekijk als" the assistant only looks things up: a card can be cancelled, not approved or changed, and the
     "Stel voor" buttons are not in the chat.
4. **The person sees a card** with what will happen, who gets a message and the whole text. The facts on the card come
   from the database (`runtime/action-card.ts`), not from the model. The action itself waits on the server for two
   hours; the browser only knows its number. The buttons (`runtime/card-words.ts`):
   - the first one says what happens, for example "Verstuur naar 2 ontvangers" or "Maak deze dienst aan";
   - **Tekst aanpassen**, on a card with a text that the assistant wrote: change the text, and the subject of a mail. The
     server makes a new card with the current data and the rights of that moment, and that one still needs a yes. When
     more changed than the text, the chat says so;
   - **Niet doen**. Asking something else or doing nothing also means that nothing happens.

   Several cards of the same internal kind, such as reminders or new shifts, can be approved with one button, as long as
   no amount stands on them and nobody gets a message.
5. **Money and many receivers ask twice.** For every `financial` card, and for a message to more than five receivers (the
   copy to the office does not count), a second question follows that names what it is about. The server requires that
   second yes: without it, it refuses.
6. **The yes** goes to `POST /api/ai/actions/[id]` and counts only for the card as it was on the screen. One click takes
   the action, a second one gets the same outcome. The facts on the card and the permission are checked again; when
   something changed, a new card is needed. Then the tool runs through `executeTool()`. Most act tools use the same domain
   function as the button on the screen, with the same mails, bells and audit row. This also works when the model is down
   or the budget is used up.
7. **The answer starts at once**: "Voert het uit" shows right after the click, then the outcome. When no card of that
   answer waits any more, the assistant goes on by itself with the result, so "stuur hem daarna een bericht" works. That
   is a new action with its own card.
8. **The trail**: `ai.tool_invoked`, `ai.tool_completed`, `ai.tool_blocked` or `ai.tool_failed`
   (`audit-sink.ts`), under the user of the person who asked and marked with `_ai`. The assistant has no account of
   its own yet. Next to it stands the normal business row, for example `placements.confirmed`.

**Shortcut:** with `AI_SHORTLIST_ACTIONS_ENABLED` a list of suggested chefs gets "Stel voor" buttons. The click is the
confirmation: `POST /api/ai/shortlist/propose` (guard `shifts.write`) → `proposePlacement()`. A blocked chef is
refused there; going on with a reason only works on the shift page.

**Working ahead, never sending:** the nightly routes (`ai-preplan` drafts, `cv-profiling` suggestions,
`ai-memory-mining` proposals, `ai-watchdog` signals) only prepare. A person publishes, accepts or sends.

**Where it stops today:** the chef and klant assistants (§1.23) only read. Mail that a chef or klant sends in does not
reach the assistant as an instruction, only as text to read.

## 1.37 — The old planning system next to the new one

The old system (ShiftManager) still runs and still takes bookings. This app does not talk to it: no link, no sync, in
either direction. "Not in this app" therefore does not by itself mean "lost klant".

1. **People and knowledge were copied by hand**, with scripts that show what they would do first and only write with
   `--execute`: `scripts/import-medewerkers.ts` (chefs), `scripts/import-debiteuren.ts` (klanten + contacts),
   `scripts/import-shiftmanager-*.ts` (profiles, notes, briefings, photos, who worked where). The input files stay
   outside the repository. Existing profiles are skipped or only filled where empty. Audits `chefs.import`,
   `clients.import`, `profiles.import_knowledge`, `chefs.import_profiles`, `chefs.import_photos`,
   `chefs.import_pair_history`, `clients.import_briefings`.
2. **History came over as totals, not as shifts**: `scripts/import-legacy-archive.ts` → `legacy_ops_months` (per
   month) and `legacy_client_totals` (per klant), audit `ops.import_legacy_archive`. It can be run again; it updates
   the same rows. Future shifts, the confirmed chefs on them and open hours can come over as real rows with
   `scripts/import-old-shifts.ts`: it only shows what it would do unless `--execute` is given, sends nothing, and
   `--undo=<run>` takes a run out again. Old numbers are kept in `external_refs` with provider `shiftmanager`.
3. **Where you see it**: a reference line on the dashboard, the klant page and the chef page, always labelled "oude
   systeem". The assistant has `ops.history`, `chefs.dossier` and `clients.dossier`. Code:
   `src/lib/domain/legacy-ops.ts`.
4. **Two rules for reading it**: do not add the archive totals to the numbers of this app, because the systems count
   differently. And do not compare the newest month with a full one: the archive holds bookings that still had to
   happen when it was copied. The code leaves such months out of totals and labels them "niet volledig".
5. **Day to day until the switch**: a shift booked in the old system does not exist here until it is imported. It has
   no placement, no hours, no invoice and no reminders in this app, and a chef who is busy there looks free here.
   Whoever plans in both checks both. `scripts/compare-old-system.ts` shows per day what differs, and cannot write.

**Where it stops today:** the archive is a snapshot; without a new import run it gets older while the old system keeps
booking. A klant without a profile here who was still booking when the archive was copied comes up in `ops.history`
(view `per_klant`) as still to be moved; one who had stopped months before shows as gone, or as
continued under a newer name. The switch-over plan is `docs/ops/moving-from-the-old-system.md`; the owner still has to
choose the date. The import has not been run on real files yet.

## 1.38 — Correcting hours that are already approved (was §2.4)

For hours that are `admin_approved` or `exported`. Not approved yet: `editHours` or `reject` (§1.26).

```
/admin/business/hours/[id] → "Corrigeren" (guard hours.approve)
   the office fills in how it should have been: times, break, rates, or "niet gewerkt", and a reason
   ↓
   correctHours(_previous, formData) shows first what it means for the chef and for the klant, in money
   ↓  second click
   correctApprovedHours()  →  src/lib/domain/hours-corrections.ts
     refused when nothing changes, or when somebody else corrected these hours in the meantime
   ↓
   INSERT shift_hour_corrections (status='approved'): the new hours, the difference and the reason
     the approved row itself stays as it was. The surcharge rules of today count for the new hours
   AUDIT: 'shift_hours.corrected' (before and after)
```

- *Difference for the chef:* the next payroll batch (§1.26), or the own invoice of a zzp chef (§1.31).
- *Difference for the klant:* the next invoice that is made (§1.25). When the hours go down on an invoice that was sent
  already and there is nothing else to bill, make a credit invoice. What was credited for good (the hours, a surcharge or
  a correction) is not in this difference.
- A payroll batch or an invoice that exists never changes. `/admin/business/hours/[id]` shows every correction with who,
  why and where the difference went.
- With `HOURS_CORRECTION_NOTICE_ENABLED` the chef and the klant each hear what changed for them; a klant whose hours were
  credited for good hears nothing. Without it nobody gets a message: tell them yourself. The reason is for the office only.
- An amount is minutes × cents ÷ 60, divided last, half a cent up. What stands on an invoice, in a batch or in an export
  keeps its amount.
- A zzp chef who has not sent an invoice for those hours yet still reads the approved amount on `/chef/facturen`, and the
  corrected one with `HOURS_CORRECTION_NOTICE_ENABLED`.

## 1.39 — Documents of a chef: upload → check → run out (was §2.7)

1. **Chef or office uploads.** The chef on `/chef/documenten` (`requestUpload`) or in the onboarding form, the office on
   `/admin/business/chefs/[id]` (`uploadRequest`). Code: `src/lib/domain/chef-documents.ts`, audit
   `chef_documents.upload_requested`. A CV and a photo need no check; every other document waits for the office. The chef
   can delete an own document as long as nobody approved it (`deleteDoc`), the office any (`deleteDocument`); audit
   `chef_documents.deleted`.
2. **Office looks what waits** on `/admin/business/chefs/documenten` (guard `chefs.write`): what has to be checked, with
   the chefs who work in the next two weeks on top, and what runs out within 30 days or did already.
3. **Office checks** on the page of the chef: `approveDocument` with the last day the document is valid, or "Geen
   einddatum" (an ID always has a date; it also fills `chefs.idExpiresAt`), or `refuseDocument` with a reason from the
   list and an explanation without numbers. A mistake: `reopenDocument`. Audits `chef_documents.approved` / `.refused` /
   `.reopened`.
4. **Chef hears a refusal** with `DOCUMENT_CHEF_MESSAGES_ENABLED`, and only a chef who can log in: bell
   `document_refused` and DocumentRefusedEmail, with the kind of document and the reason.
5. **It runs out.** `workers/document-expiry.ts` puts an approved document on `expired` after its last day. With
   `DOCUMENT_CHEF_MESSAGES_ENABLED` the chef gets the bell `document_expiring_soon` within 30 days before that day and
   `document_expired` after it. A rule on `/admin/business/reminders` can tell the same: a chef hears about one paper
   once, from whichever of the two came first.

With `DOCUMENT_REVIEW_REQUIRED` only an approved document counts for the question whether a chef has the papers to work
(§1.6). Downloading goes through `/api/chef-document/[id]`. Every download of a file, payroll CSV, invoice or
invoice CSV writes `<resource>.downloaded` (`src/lib/download-log.ts`); the bank file has its own row (§1.31).

## 1.40 — Inviting several chefs at once

1. **Office picks chefs** on `/admin/business/chefs`: a box for everybody who cannot log in yet, or whose welcome mail did
   not leave (`missedWelcome()`), and a filter `?login=none` that shows exactly those. The form is a GET to `/admin/business/chefs/uitnodigen`
   (guard `chefs.write`) with only the ids in the address.
2. **The page shows who gets a mail and who does not, with the reason**: `previewInvites()` in
   `src/lib/domain/bulk-invite.ts`. Nothing for a chef who can log in already, whose access was withdrawn, who is archived,
   without a working address, or with an address that belongs to another login or another chef that was picked.
3. **Office sends**: `sendInvites` → `inviteChefs()`. It refuses when `BULK_INVITE_ENABLED` is off, or when the list
   or an address is another one than on the screen. Per chef, one after the other, and after looking once more whether this
   chef still gets a mail on that address: `inviteChefToPortal()` + `activatePortalUser()` of §1.1, or `mailWelcomeAgain()`
   when the login works and the first mail did not leave. Access that was withdrawn stays withdrawn (`onlyInvited`). At most
   `INVITES_AT_ONCE` in one go, and no new one after four minutes. One who fails does not stop the others.
4. **The page says per chef what happened**, and the next group is ready. One audit row `chefs.bulk_invited` with the ids and
   the results, besides the rows of §1.1. A second try mails only who has not had a mail,
   to the address of the login: another one is set on `/admin/system/users/[id]`.

**Where it stops today:** mail only. Whoever has no mail address needs one on the own page first.

## 1.41 — The office fills in the papers of a chef

1. **The page of a chef says what is missing** (`getOnboardingReadiness()`), with a link to the form "Papieren en
   betaalgegevens" (`PapersForm.tsx`). It works before and after the chef sent in the onboarding form.
2. **Office saves**: `savePapers` → `saveChefPapers()` in `src/lib/domain/chef-papers-edit.ts`. The checks are those of the
   onboarding form. BSN, IBAN and account holder also need `payroll.write`. BSN, IBAN and the number of the ID are
   stored with `encryptPii()`; the page shows only their end. Something that was filled in, the full name too,
   changes only with a reason from a fixed list (`REASONS`).
   The last day of the ID is refused here once the office approved a copy (§1.39): that day comes from there.
3. **What follows**: `fullName` from the three parts of the name · with `WAADI_NOTICE_ENABLED`, clients with a
   confirmed shift to come (from 1 January 2027) hear that a chef is lent out when the chef was zzp only
   (`tellClientsAboutLending()`) · an open question to the chef is closed once nothing it asked for is missing any more
   (`settleDataRequests()`) · audit `chefs.papers_updated` with the names of the fields and the key of the reason, never a value.

**Where it stops today:** the assistant cannot write these fields. A payment batch that exists keeps the account it was
made with; the answer on the page says so when that is another one than the chef has now.

---

# Part 2 — Designs that are not built

There are none at the moment: everything that used to stand here is built and has moved. A new design goes here, marked
❌ NOT BUILT, until it is.

| Old number | Workflow | Now |
|---|---|---|
| 2.1 | Hours chain | §1.26 |
| 2.2 | Cancel-shift severity | §1.27 |
| 2.3 | Profile change request | §1.28 |
| 2.4 | Correcting hours after approval | §1.38 |
| 2.5 | AVG consent gate | §1.29 |
| 2.6 | Privacy request | §1.15 |
| 2.7 | Document approval | §1.39 |

---

# Part 3 — Wiring map: every server-callable endpoint

## 3.1 — App Router server actions

**How to read the guard.** `shifts.write` means `requirePermission("shifts", "write")` from `src/lib/permissions.ts`.
Which role has which permission: `src/lib/rbac/catalog.ts` and `/admin/system/roles`. A super_admin always passes.
"own chef" and "own klant" mean: `requireAuth()` (or `requireChefSelf()` / `requireClientSelf()`) and then the entity
is looked up through `session.user.id`, never through an id from the form.

**How an action answers.** A form that people type in gets a sentence back and keeps what was typed: its action is
`(previous, formData)` and returns that sentence (`AnswerForm`). A button sends the browser to `?ok=<code>` or
`?err=<code>`; the sentence for each code stands in `src/lib/portal-answers.ts`, and for the planning pages in
`src/app/(admin)/admin/business/answers.ts`. When a page itself fails, `error.tsx` of the office, chef, client or public
pages says so.

### Sign-in and own account

| Action | File | Auth | Mutation |
|---|---|---|---|
| `passwordLogin` | `(auth)/login/page.tsx` | Turnstile · a growing wait per account (after 5 tries, 30 seconds to 15 minutes) and per network address (after 30 tries, 1 minute to 1 hour) | signIn("password-totp") |
| `sendMagicLink` | `(auth)/login/page.tsx` | Turnstile · 3 per 10 minutes per address, 10 per hour per IP · at most 5 login mails per 10 minutes per address, checked in the `signIn` callback | signIn("resend") |
| `submit` → `requestRecovery` | `(auth)/login/forgot-password/page.tsx` | none | createIntent + sendEmail, after the answer to the browser (§1.4) |
| `submit` → `requestRecovery` | `(auth)/login/lost-2fa/page.tsx` | none | createIntent + sendEmail, after the answer to the browser (§1.5) |
| `submit` (consume) | `(auth)/recover/password/page.tsx` | token | consumeIntent + UPDATE users |
| `submit` (consume) | `(auth)/recover/2fa/page.tsx` | token | consumeIntent + wipe TOTP |
| `submit` | `(auth)/verify-2fa/page.tsx` | password step done | verify TOTP or recovery code |
| `setPassword` | `(admin)/admin/account/setup/password/page.tsx` | requireAuth, plus the current password or a current code once a password or 2FA is set (`src/lib/own-credentials.ts`) | UPDATE users.password |
| `startTotpSetup` / `confirm2FA` / `acknowledge` | `(admin)/admin/account/setup/{2fa,codes}/page.tsx` | requireAuth | cookie write · UPDATE users + generate recovery codes |
| `disable2FA` | `(admin)/admin/account/2fa/disable/page.tsx` | account.settings, plus a current code or a recovery code (5 tries per 5 minutes) | wipe TOTP and recovery codes, then on to `/admin/account/setup` to enroll again |
| `saveRoster` / `saveMeldingen` | `(admin)/admin/account/instellingen/page.tsx` | account.settings | UPSERT user_settings / notification_prefs (`setPrefs`: only the switches that changed; refused under "Bekijk als") |
| `markReadAction` / `markAllReadAction` | `/admin/notifications` · `/chef/notifications` · `/client/notifications` | notifications.read (admin) · requireAuth (portals), own rows only | UPDATE notifications.readAt |
| `subscribePushAction` | `/chef/notifications` · `/client/notifications` | requireAuth | UPSERT push_subscriptions |
| `savePrefsAction` | `/client/notifications` | requireAuth | notification_prefs (§1.20) |
| `acceptChefConsent` / `acceptClientConsent` | `(chef)/layout.tsx` · `(client)/layout.tsx` | requireAuth | INSERT consent_log (§1.29) |

### Public forms

| Action | File | Auth | Mutation |
|---|---|---|---|
| `submitApplicationAction` | `src/app/sollicitatie/actions.ts` | none (rate limit) | INSERT chef_submissions · office email · confirmation mail to the sender (§1.1) |
| `submitClientRequestAction` | `src/app/horeca-personeel-aanvragen/actions.ts` | none (rate limit) | INSERT client_submissions · office email · confirmation mail to the sender (§1.16) |
| `submitContactAction` | `src/app/contact-us/actions.ts` | none (rate limit) | INSERT client_submissions · office email (§1.16) |

### Office: planning

| Action | File | Auth | Mutation |
|---|---|---|---|
| `markTriaged` / `markRejected` / `convert` / `markFulfilledByShift` | `(admin)/admin/business/inbox/[kind]/[id]/page.tsx` | inbox.triage | UPDATE submission · INSERT chefs / clients, or a link to one we have (§1.1, §1.30) |
| `decideShiftRequest` | `(admin)/admin/business/inbox/page.tsx` | inbox.triage, for a yes also shifts.write | atomic decide client_shift_change_requests; approving a cancel also cancels the shift, approving a change goes to the page below · klant outcome email + notification (§1.11) |
| `createShift` | `(admin)/admin/business/shifts/new/NewShiftForm.tsx` | shifts.write | INSERT shifts (rates from the rate card when empty) · from a mail with the box ticked, and with clients.write: `setInboundHandled()` |
| `readIntoForm` | `(admin)/admin/business/shifts/_read-actions.ts` | shifts.write, for a mail also clients.read and its mailbox | — (reads a pasted message or a mail with `readMessage()` and gives the form back, filled in) |
| `createSpoed` | `(admin)/admin/business/spoed/page.tsx` | shifts.write | INSERT shifts with is_emergency (§1.33) |
| `propose` / `setPlacementStatus` / `chefValtUit` / `completePlacementAction` / `cancelShift` / `resendConfirmation` | `(admin)/admin/business/shifts/[id]/page.tsx` | shifts.write | INSERT / UPDATE placements, shifts · emails + notifications (§1.6, §1.26) |
| `save` (change a shift) | `(admin)/admin/business/shifts/[id]/bewerken/page.tsx` | shifts.write | `updateShift()` · asks chefs again · decides the request of the klant · emails + notifications (§1.11) |
| `replyComment` | shift page | shifts.write | sendOfficeMessage(visibility selectable) (§1.12) |
| `logContact` / `updateShiftNotes` / `saveMatchIntelAction` / `toggleClientChef` | shift page | shifts.write | INSERT contact_logs · UPDATE shifts notes · match_intel · klant favourites and blocks |
| `proposeFromDashboard` / `confirmFromDashboard` / `logChefContactFromDashboard` | `(admin)/admin/business/_actions.ts` | shifts.write | same domain functions as the shift page |
| `resolveEscalationFromDashboard` / `standDownFromDashboard` | same | shifts.write | UPDATE escalations (§1.33) |
| `snoozeSignal` / `dismissSignal` | same | cockpit.read | UPSERT dashboard_signal_state |
| `quickBelofte` | `(admin)/admin/business/page.tsx` | planning.write | INSERT agenda_events |
| `createAgendaEventAction` / `completeAgendaEventAction` / `cancelAgendaEventAction` / `reopenAgendaEventAction` / `moveAgendaEventAction` / `setChecklistItemAction` | `(admin)/admin/business/agenda/_actions.ts` | planning.write (reading the page: cockpit.read) | INSERT / UPDATE agenda_events · audit |
| `proposeFromCockpit` / `confirmFromCockpit` / `autofillFromCockpit` | `(admin)/admin/planning/page.tsx` | shifts.write | same domain functions as the shift page and the planbord |
| `draftChefAction` / `removeDraftAction` / `clearDraftsAction` / `autofillWeekAction` / `copyLastWeekAction` / `publishWeekAction` / `confirmWeekAction` / `matchesForShiftAction` | `(admin)/admin/business/roster/planbord/actions.ts` | shifts.write | placements (§1.24) |
| `createTemplate` | `(admin)/admin/business/templates/new/page.tsx` | templates.write | INSERT shift_templates · audit |
| `addException` / `removeException` / `toggleActive` | `(admin)/admin/business/templates/[id]/page.tsx` | templates.write | mutate shift_template_exceptions / shift_templates.active · audit |

### Office: chefs, klanten and communication

| Action | File | Auth | Mutation |
|---|---|---|---|
| `addChef` | `(admin)/admin/business/chefs/new/page.tsx` | chefs.write | INSERT chefs · audit chefs.create (§1.1) |
| `addClient` | `(admin)/admin/business/clients/new/page.tsx` | clients.write | INSERT clients · audit clients.create (§1.1) |
| `doInviteToPortal` / `doActivatePortal` / `doInviteAndActivate` / `doDisablePortal` | `(admin)/admin/business/chefs/[id]/page.tsx` · `clients/[id]/page.tsx` | chefs.write · clients.write | INSERT / UPDATE users, chefs.userId / clients.userId · PortalInviteEmail (§1.1) · access that was withdrawn comes back only with "Toegang teruggeven" |
| `approveProfileChange` / `rejectProfileChange` (→ `decideProfileChange`) | `(admin)/admin/business/chefs/[id]/page.tsx` | chefs.write | apply field → chefs · atomic UPDATE profile_change_requests · chef outcome email (§1.28) |
| `updateBasics` / `saveChefIntel` / `saveOwnerTags` / `toggleWhatsapp` / `rateChefInternally` / `doRequestData` / `acceptCvSuggestion` / `dismissCvSuggestion` | same | chefs.write | UPDATE chefs · INSERT ratings (internal) / profile_data_requests · decide profile_suggestions |
| `uploadRequest` / `deleteDocument` / `approveDocument` / `refuseDocument` / `reopenDocument` | same | chefs.write | chef_documents + R2 · a refusal: notification + email to the chef (§1.39) |
| `setDays` | same | chefs.write | `setChefDays()` · chef_availability with `source='office'` (§1.8) |
| `saveCurrentSearch` / `removeSavedSearch` | `(admin)/admin/business/chefs/_actions.ts` | chefs.read | saved_searches |
| `savePapers` | `(admin)/admin/business/chefs/[id]/page.tsx` | chefs.write, and payroll.write for BSN, IBAN and account holder | `saveChefPapers()` · UPDATE chefs · audit chefs.papers_updated (§1.41) |
| `sendInvites` | `(admin)/admin/business/chefs/uitnodigen/page.tsx` | chefs.write | `inviteChefs()` · INSERT / UPDATE users, chefs.userId · PortalInviteEmail per chef (§1.40) |
| `versturen` (group message) | `(admin)/admin/business/chefs/bericht/page.tsx` | chefs.write | notification + email per chef (§1.35) |
| `approveClientChange` / `rejectClientChange` (→ `decideClientChange`) | `(admin)/admin/business/clients/[id]/page.tsx` | clients.write | atomic UPDATE client_change_requests · apply value + outbox (not for a recurring shift, §1.10) · klant outcome email |
| `updateBasics` / `updateBriefing` / `updateClientType` / `saveClientIntel` / `removeClientChef` | same | clients.write | UPDATE clients · audit |
| `saveClientContact` / `removeClientContact` | same | clients.write | client_contacts · audit clients.contact_saved / clients.contact_removed (Part 4.5) |
| `toggleHandled` | `(admin)/admin/business/berichten/page.tsx` | clients.write | UPDATE inbound_messages |
| `createPostAction` / `deletePostAction` / `togglePinAction` / `presignBoardImageAction` | `(admin)/admin/business/board/actions.ts` | board.write | board_posts · board_post_images · notification to chefs |
| section, field and `publishForm` actions | `(admin)/admin/business/forms/[slug]/actions.ts` | forms.write | forms · form_sections · form_fields |
| `createRule` / `updateRule` / `switchRule` / `deleteRule` | `(admin)/admin/business/reminders/actions.ts` | reminders.write | reminder_rules |

### Office: hours and money

| Action | File | Auth | Mutation |
|---|---|---|---|
| `bulkApprove` | `(admin)/admin/business/hours/page.tsx` (looking: hours.read) | hours.approve | `approveHoursBulk()` → `approveHoursRow()` per id, one tx each · reports the skipped rows (§1.26) |
| `approve` / `reject` / `editHours` / `finalizeHours` / `voidHours` | `(admin)/admin/business/hours/[id]/page.tsx` | hours.approve | UPDATE shift_hours · notif · email |
| `correctHours` | same | hours.approve | INSERT shift_hour_corrections, no message (§1.38) |
| `approveHoursFromDashboard` | `(admin)/admin/business/_actions.ts` | hours.approve | `approveHoursRow()` |
| `createBatchAction` / `markExportedAction` / `cancelBatchAction` | `(admin)/admin/business/payroll/actions.ts` | payroll.write | INSERT batches + lines · UPDATE statuses (§1.26) |
| `settleClaimAction` | same | payroll.write | expense claim "al betaald buiten het systeem", and undoing it (§1.32) |
| `generateInvoiceAction` / `sendInvoiceAction` / `sentByHandAction` / `voidInvoiceAction` / `creditAction` | `(admin)/admin/business/invoices/actions.ts` | invoices.write | invoices + invoice_lines · klant email for `sendInvoiceAction` (§1.25) |
| `markPaidAction` / `addPaymentAction` / `reversePaymentAction` | same | invoices.write | invoice_payments · invoices sent ↔ paid (§1.25) |
| `sendReminderAction` | same | invoices.write | UPDATE invoices · email · notif (§1.30 step 11) |
| `openDisputeAction` / `closeDisputeAction` / `pauseRemindersAction` | same | invoices.write | UPDATE invoices, holds the reminders back (§1.25) |
| `addLineAction` / `removeLineAction` / `setOrderNumberAction` | same | invoices.write | invoice_lines + invoice totals · order number (§1.30) |
| `save` (company details) | `(admin)/admin/business/bedrijfsgegevens/page.tsx` | settings.write | business_settings `company_details` · a new account number: notification to every active owner (§1.25) |
| `approveAction` | `(admin)/admin/business/chef-invoices/actions.ts` | payroll.write | `decideChefInvoice()` · chef_invoice_items · notification (§1.31) |
| `decideAction` | same | payroll.write (reject) · payroll.pay (mark paid) | UPDATE chef_invoices · notification (§1.31) |
| `decideExpense` / `decideVacation` | `(admin)/admin/business/chef-requests/page.tsx` | payroll.write · chefs.write (+ payroll.write for a payout) | UPDATE chef_expense_claims / chef_vacation_requests · blocked days for time off · notification (§1.32) |
| `changeAmount` | same | payroll.write | what the klant pays for a claim, and its line on an open draft (§1.32) |
| `batchAanmaken` / `betaaldMarkeren` / `batchAnnuleren` | `(admin)/admin/business/betalingen/actions.ts` | payroll.pay | betaalbatches + regels · chef_invoices → paid (§1.31) |
| `opslaan` | `(admin)/admin/business/tarieven/page.tsx` | settings.write | business_settings `rate_card` |
| `opslaan` / `verwijderen` | `(admin)/admin/business/toeslagen/page.tsx` | settings.write | surcharge_rules |
| `save` | `(admin)/admin/business/money-assumptions/page.tsx` | settings.write | business_settings money assumptions |
| `saveHoursReminders` / `saveAvailabilityReminders` / `saveDailyBriefing` | `(admin)/admin/business/instellingen/page.tsx` | settings.write | business_settings switches |

### System and access

| Action | File | Auth | Mutation |
|---|---|---|---|
| `inviteStaff` | `(admin)/admin/system/users/new/page.tsx` | users.invite | INSERT users + user_roles (§1.2) |
| `reset2FA` / `activateAccount` / `disableAccount` / `changeEmail` / `manageRoles` / `setOverride` | `(admin)/admin/system/users/[id]/page.tsx` | users.write | UPDATE users · user_roles · user_permissions (§1.3) |
| `savePerms` / `addRole` | `(admin)/admin/system/roles/page.tsx` | roles.write | roles · role_permissions |
| `addEmployee` / `manageRoles` / `setOverride` | `(admin)/admin/business/team/page.tsx` · `team/[id]/page.tsx` | team.manage | INSERT users · user_roles · user_permissions |
| `saveRoute` | `(admin)/admin/system/notifications/page.tsx` | notifications.routes | UPSERT notification_routes (Part 4.4) |
| `createAction` / `deleteAction` / `grantAction` / `revokeAction` | `(admin)/admin/system/inboxen/page.tsx` | system.write | inboxes · inbox_access |
| `retryAssistant` | `(admin)/admin/assistant/actions.ts` | assistant.use | clears the note that the supplier refused, so the next question tries again |
| `putBack` | `(admin)/admin/assistant/acties/actions.ts` | assistant.use, own action | the same undo as in the chat (`undoAction()`, §1.36) |
| `retry` | `(admin)/admin/business/integrations/outbox/page.tsx` | integrations.write | UPDATE integration_outbox · re-queue |
| `replay` | `(admin)/admin/system/webhooks/[id]/page.tsx` | webhooks.replay | re-process webhooks_received |
| `sendTest` | `(admin)/admin/system/webhooks/page.tsx` | webhooks.replay | a test delivery of the old forms, only with `JOTFORM_WEBHOOK_SECRET` (§1.16) |
| `create` (manual privacy intake) | `(admin)/admin/system/privacy-requests/new/page.tsx` | privacy.process | createPrivacyRequest(off-portal, identity=not_started) · audit |
| `doClaim` / `doSetIdentity` / `doLogMessage` / `doExtendSla` / `doWithdraw` / `doDecide` | `(admin)/admin/system/privacy-requests/[id]/page.tsx` | privacy.process | atomic UPDATE privacy_requests / INSERT privacy_request_messages · audit · requester email (extension/outcome) |
| `doBuildExport` · `doApplyCorrection` / `doErase` (PR-AVG-2) | same | privacy.export · privacy.process, + identity verified + typed-confirm (erase) | buildUserDataExport (zip→R2) · applyCorrection (allow-listed field, before/after audit) · eraseUserData (anonymise + R2 purge + legal-hold-aware + tombstone) |
| `updatePolicy` (PR-AVG-3) | `(admin)/admin/system/retention/page.tsx` | retention.run | UPDATE retention_policies (period/basis/desc) · audit retention_policies.updated |

### Chef portal

| Action | File | Auth | Mutation |
|---|---|---|---|
| `respond` / `cancel` | `(chef)/chef/shifts/[placementId]/page.tsx` | own chef + own placement | UPDATE placements · cancel: shift status + outbox + emails + notifications (§1.17, §1.27) |
| `recordSignal` / `recordReturnSignal` / `setClientPref` | same | own chef + own placement | shift_signals · chef_events · chef_client_prefs |
| `submitHours` / `submitAsPlanned` / `submitReview` | `(chef)/chef/hours/[placementId]/page.tsx` | own chef + own placement, shift ended | The first two call `submitHours()` in `src/lib/domain/hours.ts`: UPDATE shift_hours + audit · outbox · notification · email / INSERT shift_hour_reviews |
| `toggleDate` / `setRange` / `quickBlock` / `repeatLastWeekAction` / `confirmDaysAction` / `savePreferences` | `(chef)/chef/availability/page.tsx` | own chef | INSERT/DELETE chef_availability · UPDATE chefs (§1.8) |
| `interestAction` / `withdrawAction` / `askAction` / `claimAction` | `(chef)/chef/open/page.tsx` | own chef | shift_interests · placements (§1.33, §1.34) |
| `saveProfile` / `requestChange` | `(chef)/chef/profile/page.tsx` | own chef | UPDATE chefs · audit / INSERT profile_change_requests (§1.28) |
| `acceptAction` / `dismissAction` | `(chef)/chef/profile/compleet/page.tsx` | own chef | decide profile_suggestions |
| `submitExpense` / `submitVacation` / `requestReceiptUpload` | `(chef)/chef/declaraties/page.tsx` | own chef | chef_expense_claims / chef_vacation_requests (§1.32) |
| `submitInvoice` / `requestInvoiceUpload` | `(chef)/chef/facturen/page.tsx` | own chef | chef_invoices (§1.31) |
| `requestUpload` / `deleteDoc` | `(chef)/chef/documenten/page.tsx` | own chef | chef_documents + R2 (§1.39) |
| `saveDraftAction` / `submitOnboardingAction` / `requestOnboardingUpload` | `(chef)/chef/onboarding/actions.ts` | own chef | UPDATE chefs · chef_field_values · consent_log |
| `toggleReactionAction` | `(chef)/chef/board/page.tsx` | requireAuth | board_reactions |
| `setLocale` | `src/lib/i18n/set-locale.ts` | none (own browser only) | language cookie, nothing in the database (flag `I18N_ENABLED`) |

### Klant portal

| Action | File | Auth | Mutation |
|---|---|---|---|
| `submitPortalRequest` | `(client)/client/request/page.tsx` | own klant | INSERT client_submissions (§1.7) |
| `cancelSubmission` | `(client)/client/requests/page.tsx` | own klant | atomic UPDATE client_submissions → cancelled_by_client · admin email + notification |
| `requestShiftChangeAction` / `requestCancelAction` | `(client)/client/shifts/[shiftId]/page.tsx` | own klant | INSERT client_shift_change_requests (dup-guarded) · admin email + notification (§1.11) |
| `sendChefComment` | same | own klant + own shift | addPlacementComment(client/client_visible) · admin email |
| `setFavoriteChefAction` | same | own klant + own rating | UPDATE clients.favoriteChefIds (§1.14) |
| `sign` / `reject` | `(client)/client/shifts/[shiftId]/hours/page.tsx` | own klant | UPDATE shift_hours · outbox · notif · email (§1.26) |
| `submitRatingAction` | `(client)/client/shifts/[shiftId]/rate/page.tsx` | own klant + own shift | submitRating() · INSERT ratings + recompute chefs rollup |
| `saveClientProfile` | `(client)/client/profile/page.tsx` | own klant | UPDATE clients · audit · outbox · (billing-email-changed mail to OLD addr) (§1.10) |
| `requestClientChange` | same | own klant | INSERT client_change_requests · admin email |
| `requestTemplateChange` | `(client)/client/templates/page.tsx` | own klant + own template | INSERT client_change_requests field='template:<id>' · admin email |
| `saveDraftAction` / `submitOnboardingAction` / `requestOnboardingUpload` | `(client)/client/onboarding/actions.ts` | own klant | UPDATE clients · consent_log |

Both portals also have `submit` on `/chef/privacy` and `/client/privacy` (→ `createPrivacyRequest`, §1.15), next to it
`takeBack` (→ `takeBackAgreement()`, `src/components/privacy/ConsentWithdrawal.tsx`, own login only), and
`rotateSecret` on the calendar pages (a new link for the calendar feed; the office has the same on
`/admin/business/agenda`).

## 3.2 — API routes

### Public

| Route | Method | Purpose |
|---|---|---|
| `/api/health` | GET | Status JSON for uptime monitors |
| `/api/csp-report` | POST | CSP Report-Only collector. Keeps only a known directive and addresses without the part after `?` (of our file storage only the host), reads at most 16 KB, always answers 204 |
| `/api/intake/chef` · `/api/intake/client` | POST | Deliveries of the old forms: 410 without `JOTFORM_WEBHOOK_SECRET`, 401 with a wrong key, see §1.16 |
| `/api/webhooks/resend` | POST | Resend delivery webhooks (signed) → email_events table |
| `/api/webhooks/resend-inbound` | POST | Inbound mail (signed) → inbound_messages + notification `inbound_message`. Answers 503 until its secret is set |

### Auth-gated

| Route | Method | Auth | Purpose |
|---|---|---|---|
| `/api/auth/[...nextauth]` | * | none/jwt | Auth.js endpoints (signin/callback) |
| `/api/chef-photo/[id]` | GET | chef-self · chefs.read · **klant** (clientVisible+verified photo of a chef on their shift — PR-KLANT-3) | Presigned R2 image |
| `/api/chef-document/[id]` | GET | chef-self · chefs.write · klant (clientVisible+verified, chef on their shift) | Ownership-gated download (any type, not just photo) |
| `/api/office-file/[kind]/[id]` | GET | staff, by right | Opens a client document, chef invoice or receipt and writes one audit line |
| `/api/invoice/[id]/pdf` | GET | invoices.read (every invoice, also a draft) · klant: own `sent`, `paid` and `credit` invoices, with `CLIENT_INVOICE_DETAILS_ENABLED` | The invoice as PDF, writes one audit line (`invoices.downloaded`) |
| `/api/chef/arrival` | POST | own chef + own shift | "Ik ben er bijna / ik ben er" (flag `ARRIVAL_TRUST_ENABLED`) |
| `/api/ai/chat` | POST | owner · super_admin · planner, when in `AI_AUDIENCE` | One question to the office assistant, streamed answer, §1.22 and §1.36 |
| `/api/ai/prepared` | POST | the office, when in `AI_AUDIENCE`, plus the right of the line | A line of "Klaar voor jou" becomes a card, §1.36 |
| `/api/ai/portal/chat` | POST | chef · klant, when in `AI_AUDIENCE` | One question to a portal assistant, streamed answer, §1.23 |
| `/api/ai/stop` | POST | requireAuth, own chat | Stop the answer that is being made |
| `/api/ai/conversation` | GET · DELETE | requireAuth, own chat (GET: when in `AI_AUDIENCE`) | Load or wipe the chat. Only the server writes it |
| `/api/ai/actions/[id]` | POST | requireAuth, own action | Approve an action the assistant prepared (with the lines that were left out), cancel it, change the text on its card, or undo what was done, §1.36 |
| `/api/ai/feedback` | POST | requireAuth | Thumbs up / down on an answer |
| `/api/ai/shortlist/propose` | POST | shifts.write | "Stel voor" under a list of chefs, §1.36 |
| `/api/admin/emails/[template]` | GET | super_admin | Preview of an email template |
| `/api/impersonate/[userId]` · `/api/impersonate/stop` | POST | super_admin | View the app as another user, audited. A refusal sends the browser to the page of that user or to the user list, which says why nothing started, and ends a view that was still running (audit `impersonation.stop`). Not logged in goes to `/login`, without super_admin to the own first page. The cookies count only for the login that started it (`src/lib/viewing-as.ts`), and logging out clears them |

### Downloads and calendar feeds (outside `/api`)

| Route | Auth | Purpose |
|---|---|---|
| `/chef/calendar.ics` · `/client/calendar.ics` · `/admin/business/calendar.ics` | token in the link, NOT session | ICS feed. Closed for a disabled account. Chef: name and number of the contact only after a yes and while the shift stands; klant: the name of the chef likewise. `lang=en` on the link of a chef gives it in English |
| `/admin/business/payroll/[id]/export.csv` | payroll.export | Payroll CSV, built on download (§1.26) |
| `/admin/business/invoices/export.csv` | invoices.read | Invoice export for the bookkeeper: one row per invoice per VAT rate |
| `/admin/business/betalingen/[id]/sepa.xml` | payroll.pay, POST from the button; opening the address leads back to the page | SEPA bank file (§1.31) |
| `/admin/system/privacy-requests/[id]/download` | privacy.export | 302 to a presigned R2 link (~7d) · audit export_download_link_created |

### Cron routes

All are `GET` with `Authorization: Bearer <CRON_SECRET>`. Who calls them, and when: §3.3.
`ai-memory-mining` · `ai-preplan` · `ai-watchdog` · `clockout-digest` · `cv-profiling` · `daily-briefing` ·
`deliver-push` · `health-check` · `invoice-reminders` · `offer-expiry` · `onboarding-nudge` ·
`shift-reminders` (each under `/api/cron/`).

## 3.3 — Workers (Railway cron)

`workers/supervisor.ts` is one process that starts every job below on its schedule (Europe/Amsterdam). The full list
with cron times, plus the Vercel crons, is in [`docs/STATE.generated.md`](docs/STATE.generated.md) under "Scheduled
work". This table only says what each job does. "Switch" is the flag or setting in the code; whether it is on in
production is in [`MEMORY.md`](MEMORY.md). What came of the last run (ok, skipped or failed, with the reason) is kept
per job in `business_settings` under `job:<name>` and shown on `/admin/system/health`.

**Jobs that do the work themselves**

| Worker | Purpose | Writes | Switch |
|---|---|---|---|
| `workers/generate-recurring-shifts.ts` | Materialize recurring-template shifts (overnight-aware, idempotent, §1.13) | shifts · audit shift_templates.generated | — |
| `workers/complete-placements.ts` | Confirmed placement → completed when endsAt+1h is past, draft hours, shift → completed. Also makes hours for completed placements of the last 60 days that have none, and leaves cancelled shifts alone (§1.26) | placements · shift_hours · shifts | — |
| `workers/hours-reminders.ts` | Chef 24/72h nudge (draft hours), klant 5d sign-reminder, admin 10d alert to the people set for `hours_admin_force_approve_needed`; a refused alert is tried again the next day. Ends as failed when not one mail could leave. Idempotent via audit_log stage markers | notifications + email | `/admin/business/instellingen` (`HOURS_REMINDERS_ENABLED="false"` = hard stop) |
| `workers/availability-reminder.ts` | Weekly nudge to chefs to fill in availability. Ends as failed when not one mail could leave | notifications + email + audit availability_reminder.sent | `/admin/business/instellingen` (`AVAILABILITY_REMINDERS_ENABLED="false"` = hard stop) |
| `workers/reminders.ts` | Runs the office's own rules from `/admin/business/reminders`. A rule that fails does not stop the others; the job then ends as failed and names the rule. While mail is held back a rule that mails writes nothing down as sent. A rule about papers leaves out the chef who heard about that paper already | reminder_sends · notifications · audit reminder.* | `REMINDERS_ENABLED` |
| `workers/document-expiry.ts` | Approved document past its last day → `expired` (Dutch calendar days). Bell to the chef within 30 days before that day and one after it, once per paper; silent when a rule on `/admin/business/reminders` tells the chef (§1.39) | chef_documents · notifications | the bells: `DOCUMENT_CHEF_MESSAGES_ENABLED` |
| `workers/deliver-outbox.ts` | Drain integration_outbox: atomically ack `internal` breadcrumbs (pending→sent) + write an integration_runs row; rows of a provider without a receiver end as `skipped` with the reason | integration_outbox · integration_runs · audit integration.outbox_delivered | — |
| `workers/payingit-sync.ts` | Dry run: mails which approved hours wait for payroll: in no live batch, and not of a zzp chef, with corrections and approved claims. Names the total for the chefs and the part that is surcharges. To the people set for `weekly_digest`. No API call | email · audit worker.payingit_sync_dryrun | — |
| `workers/metrics-snapshot.ts` | One row per chef and per klant per Dutch day for the KPI pages; writes the last 35 days again each night | chef_metrics_daily · client_metrics_daily | — |
| `workers/error-digest.ts` | Counts all errors of the last 24 hours in error_log (not the browser reports) and lists the newest, critical first → email to the people set for `error_critical`. No errors: no mail | email | — |
| `workers/weekly-digest.ts` | New leads, placements, money and fill rate of the seven whole Dutch days up to yesterday; what is open or not invoiced at that moment (hours with surcharges, corrections and costs); the first shifts of the week ahead → the people set for `weekly_digest` | email | — |
| `workers/backup.ts` | Every night an encrypted copy of the database in a bucket of its own, fetched again and counted; removes copies older than 30 days. Switching on and restoring: `workers/README.md` | R2 · backup_runs | `BACKUP_ENABLED` |
| `workers/retention.ts` (PR-AVG-3) | AVG storage-limitation purge. **DOUBLE-GATED**: RETENTION_ENABLED!=="true" → disabled/exit; else RETENTION_DRY_RUN!=="false" → dry-run report; else live. Purges soft-deleted chef_documents / orphan chefs / clients past retention_policies period, with everything in their folder in R2, skipping legal holds. A row stays when its file cannot be deleted, and the run then counts as failed. Report PDFs of the assistant go after 2 days. Also prunes finished outbox rows, old vectors, chats with the assistant that were not used for a while, the old values of what the assistant changed, remembered facts that no longer count, handled office reminders, counters of tries, and notifications after a year; those have a standard period, which a `retention_policies` row overrides (not for vectors) | DELETE + R2 deleteObject + audit retention.* | `RETENTION_ENABLED` + `RETENTION_DRY_RUN` |

Which people at the office get the mail of a worker is looked up in the same list as in the app: `officeRecipients()` in
`workers/_lib.ts`, the SQL copy of `recipientsFor()` with the personal switches (Part 4.4). Railway needs
`APP_ENV=production` before a worker may mail people. Without it the mail goes to the test mailbox in
`MAIL_REDIRECT_TO`. When that is empty no mail leaves, the job stops with an error, and the reason is on
`/admin/system/health`.

**Jobs that are a route in the app** (the supervisor calls the route itself; the route does the work and checks the same
flag again)

| Job | Route | What it does | Switch |
|---|---|---|---|
| `daily-briefing` | `/api/cron/daily-briefing` | Morning briefing for the people chosen on `/admin/business/instellingen`, each with their own agenda and tasks and only what they may see; nobody chosen is the active owner with the oldest account (`morningReaders()`): called every hour, sends from the hour chosen in the settings, once a day. If neither the bell nor the mail arrived it tries again an hour later; if only the mail was refused, the owner has it under the bell and it is not sent again | `/admin/business/instellingen` |
| `invoice-reminders` | `/api/cron/invoice-reminders` | Payment reminders on working days at 10:00: mail and bell to the klant, bell to the office (`client_signal`) when a person has to look (§1.30 step 11) | `INVOICE_REMINDERS_ENABLED` (trial) · `INVOICE_REMINDERS_SEND` |
| `onboarding-nudge` | `/api/cron/onboarding-nudge` | Bell to chefs and klanten with missing onboarding fields (a chef is not asked for an ID that waits for the office) + summary to the office (`client_signal`) | `ONBOARDING_NUDGE_ENABLED` |
| `ai-watchdog` | `/api/cron/ai-watchdog` | Bell to the office about stale shifts and silent chefs (`shift_alert`) and low ratings (`client_signal`) | `AI_WATCHDOG_ENABLED` |
| `ai-memory-mining` | `/api/cron/ai-memory-mining` | Proposes things to remember from what each owner typed in the chat since the last good night (not from the answers), at most 7 days back and 100 messages, the oldest first, at most 3 proposals per person. A night without a usable answer is read again. Skipped when the owner has no assistant; out of credit or a wrong setting counts as failed | `AI_MEMORY_MINING_ENABLED` |
| `ai-preplan` | `/api/cron/ai-preplan` | Fills the coming week with drafts nobody sees until they are published, in the name of `firstOwner()` | `AI_PREPLAN_ENABLED` |
| `cv-profiling` | `/api/cron/cv-profiling` | Suggests profile fields from the CVs that chefs uploaded themselves: the last one per chef, newest first, at most 40 a night. Each CV is read once; one without readable text is noted and not tried again. A CV that gives nothing usable, is not in the storage or cannot be saved is tried three times (audit `ai.cv_failed`) and then left alone until there is another file. No credit, a wrong key or a service that is down does not count as a try. The job counts as failed when it fails on all of them. Skipped when the assistant is off; out of credit or a wrong setting counts as failed | `CV_AI_PROFILING_ENABLED` |
| `push-deliver` | `/api/cron/deliver-push` | Sends the `web_push` and `whatsapp` outbox rows; with a channel off its waiting rows end as `skipped` | `WEB_PUSH_ENABLED` · `CHEF_WHATSAPP_ENABLED` |
| `offer-expiry` | `/api/cron/offer-expiry` | Bell to the office (`shift_alert`) when a proposal gets no answer; an offer that was made anew and lapses again gives a new bell (§1.6) | `OFFER_EXPIRY_SWEEP_ENABLED` (trial) · `OFFER_EXPIRY_SWEEP_SEND` |
| `clockout-digest` | `/api/cron/clockout-digest` | One bell a day to the office (`client_signal`) about finished shifts that need a second look | `CLOCKOUT_DIGEST_ENABLED` |
| `shift-reminders` | `/api/cron/shift-reminders` | Bell (and push) to the chef 24 hours, 2 hours and 15 minutes before a shift, at most 100 per run. Kept per start time, so a shift that moves is reminded again | `SHIFT_REMINDERS_ENABLED` (trial) · `SHIFT_REMINDERS_SEND` |
| `health-check` | `/api/cron/health-check` | Looks at every part of the system (`src/lib/integrations/health-report.ts`). Mail and bell to the people set for `error_critical` when an important part is late or broken, at most once a day per problem, and one line when it is over. A refused mail is tried again at the next check. Database down: one mail straight to `JEZZA_EMAIL` | `HEALTH_ALERTS_ENABLED` |

Vercel calls `clockout-digest`, `shift-reminders` and `health-check` too (`vercel.json`). A later second
call is harmless: each knows what it already did. For `health-check` it is on purpose: that way a stop of the whole
Railway service is noticed as well. On Railway `shift-reminders` runs at 7, 22, 37 and 52 minutes past the hour, so never at the
same moment as on Vercel.

**On the Mac, optional:** `scripts/backup-neon.sh` (weekly database dump via launchd, writes `backup_runs`) and
`scripts/restore-drill.sh` (restores the last dump into a test database, writes `restore_drills`) are an older, extra
copy. The backup is the job `backup` above.

---

# Part 4 — EVENT MAP (the linkage doc)

Every email, every in-app notification, every outbox event — single table.
The point of this map: **when wiring a new server action, check this table to see what should fire.**

## 4.1 — Emails (every send must create an `email_messages` row — PR-CHEF-8 enforcement)

"Routable" = the office can change the recipients on `/admin/system/notifications` (Part 4.4). "Klant seam" =
`recipientsForClient()` (Part 4.5). The audit column shows the row the action writes next to the mail.

| Template | Trigger | Recipient | Routable? | Audit action |
|---|---|---|---|---|
| MagicLinkEmail (eventKey `login_link`) | signIn("resend") | identifier | no | (Auth.js) |
| PortalInviteEmail (chef) | activatePortalUser / mailWelcomeAgain | users.email | no | users.activate · chefs.bulk_invited when it is sent again |
| PortalInviteEmail (client) | activatePortalUser | users.email | no | users.activate |
| PortalInviteEmail (internal) | inviteInternalStaff | user.email | no | users.invite_internal |
| RecoveryEmail (password / totp) | requestRecovery | user.email | no | auth.recovery_requested |
| ShiftProposedEmail | proposePlacement, also when a lapsed offer is sent again | chef.email | no | placements.propose |
| ChefProposedKlantEmail | proposePlacement | klant seam `chef_proposed` | klant can mute | placements.propose |
| ChefWeekPlanningEmail / KlantWeekPlanningEmail (+ .ics) | publishDraftsForPeriod (§1.24) | chef.email / klant seam `chef_proposed` | klant can mute | placements.publish |
| ShiftConfirmedClientEmail | placement → confirmed, a spoed claim (§1.33), or `resendConfirmation`; with the rate and terms, and the lending notice, behind their switches (§1.6) | klant seam `shift_confirmed` | klant can mute | placements.confirmed · placements.emergency_claimed · placements.client_confirmation_resent |
| ShiftConfirmedChefEmail | placement → confirmed | chef.email | no | placements.confirmed |
| ShiftCancelledByChefClientEmail | chef cancel (§1.27) | klant seam `generic` | no | placements.chef_cancelled |
| ShiftCancelledByChefAdminEmail | chef cancel (§1.27) | recipientsFor('chef_submission_received') | YES | placements.chef_cancelled |
| ShiftNewsEmail (chef) | cancelShift, or approving a klant cancel request (§1.11) | chef.email (asked, accepted and confirmed chefs) | no | shifts.cancelled |
| ShiftNewsEmail (chef) | chefValtUit or taken off by the office (not after a no-show) · an open offer taken back · a changed shift, also when the chef is asked again (§1.6, §1.11), with `SHIFT_NEWS_CHEF_ENABLED` | chef.email | no | placements.chef_valt_uit · placements.cancelled · shifts.updated |
| ShiftNewsEmail (klant) | cancelShift · chefValtUit or taken off by the office · a changed shift · a message of the office with its text (§1.12), with `SHIFT_NEWS_CLIENT_ENABLED` | klant seam `generic` | no | shifts.cancelled · placements.chef_valt_uit · placements.cancelled · shifts.updated · placement_comments.created |
| HoursSubmittedKlantEmail | chef submitHours, or signed hours that the office changed (§1.26) | klant seam `hours_ready_to_sign` | klant can mute | shift_hours.submit · shift_hours.admin_edited |
| HoursSignedChefEmail | klant signs | chef.email | no | shift_hours.client_signed |
| HoursSignedAdminEmail | klant signs | recipientsFor('hours_signed') | YES | shift_hours.client_signed |
| HoursRejectedByKlantChefEmail | klant rejects | chef.email | no | shift_hours.client_rejected |
| HoursApprovedChefEmail | admin approves | chef.email | no | shift_hours.admin_approved |
| HoursApprovedKlantEmail | admin approves | klant seam `hours_approved` | no | shift_hours.admin_approved |
| HoursRejectedByAdminEmail | admin rejects | chef.email + klant seam `hours_admin_rejected` | no | shift_hours.admin_rejected |
| Hours reminder chef (worker HTML) | hours-reminders 24/72h on draft | chef.email | no | shift_hours.reminder_chef (stage 24h/72h) |
| Hours reminder klant (worker HTML) | hours-reminders 5d on submitted | the `hours_approval` contact, else clients.email, else billing_email | klant can mute | shift_hours.reminder_klant (stage klant_5d) |
| Hours force-approve alert (worker HTML) | hours-reminders 10d on submitted | `hours_admin_force_approve_needed` | YES | shift_hours.reminder_klant (stage admin_10d) |
| HoursReminderChefEmail / HoursReminderKlantEmail | assistant tool `hours.send_reminder` | chef.email / klant seam `hours_ready_to_sign` | klant can mute | ai.tool_completed |
| RatingPendingKlantEmail | approveHoursRow | klant seam `rating_pending` | klant can mute | shift_hours.admin_approved |
| InvoiceKlantEmail (+ PDF), also for a credit invoice | sendInvoice (§1.25) | klant seam `invoice_sent` | no | invoices.issued · invoices.sent |
| OwnerMessageEmail | assistant `email.send` / `email.send_to_chef` / `email.send_to_client` · group message · daily briefing · invoice reminders | the person written to | no | chefs.bulk_message_sent (group message) |
| OwnerMessageEmail | confirmLeadToSender: confirmation after `/sollicitatie` or `/horeca-personeel-aanvragen` (eventKey `lead_confirmation`, §1.16) | the sender | no | (row in `*_submissions`) |
| OwnerMessageEmail | health alarm (`/api/cron/health-check`, §3.3) | recipientsFor('error_critical') | YES | — |
| ProfileDataRequestEmail | doRequestData, or the assistant; only to a chef who can log in, opens `/chef/profile/compleet` | chef.email | no | profile_data_request.created |
| DocumentRefusedEmail | refuseDocument (§1.39), with `DOCUMENT_CHEF_MESSAGES_ENABLED` | chef.email | no | chef_documents.refused |
| AvailabilityReminderInline (inline) + worker HTML | assistant `chefs.send_availability_reminder` / worker | chef.email | no | availability_reminder.sent (worker) |
| ChefProfileChangeOutcomeInline (inline) | decideChefProfileChange (§1.28) | chef.email | no | chef.profile_change_approved / .rejected |
| Chef change request (inline) | requestChange (§1.28) | recipientsFor('chef_submission_received') | YES | chef.profile_change_requested |
| ClientChangeRequestAdminInline (inline) | requestClientChange (§1.10) | recipientsFor('client_portal_request') | YES | client.change_requested |
| ClientChangeOutcomeInline (inline) | decideClientChange (§1.10) | klant seam `generic` | no | client.change_approved / .rejected |
| BillingEmailChangedKlantEmail | saveClientProfile | the OLD billing address | no | client.profile_updated |
| ClientChangeRequestAdminEmail | createShiftChangeRequest, with the costs the klant was shown (§1.11) | recipientsFor('client_portal_request') | YES | client_shift_change.change_requested / .cancel_requested |
| ClientChangeRequestOutcomeKlantEmail | decideShiftChangeRequest, or saving the shift with the request; names what was changed (§1.11) | klant seam `client_shift_change_requested` | klant can mute | client_shift_change.approved / .rejected |
| ClientSubmissionCancelledInline (inline) | cancelClientSubmission | recipientsFor('client_portal_request') | YES | client_submission.cancelled_by_client |
| ClientCommentAdminInline (inline) | sendChefComment | recipientsFor('client_portal_request') | YES | placement_comments.created |
| ClientTemplateChangeAdminInline (inline) | requestTemplateChange | recipientsFor('client_portal_request') | YES | client.template_change_requested |
| LeadOfficeNotice (inline) | mailOfficeAboutLead: public forms, old form routes (§1.16) | recipientsForForm(…) or recipientsFor(…) | YES | (row in `*_submissions`) |
| Portal request (inline) | createPortalRequest (§1.7) | recipientsFor('client_portal_request') | YES | client.portal_request_submitted |
| PrivacyRequestReceivedAdminEmail | createPrivacyRequest | recipientsFor('privacy_request') | YES | privacy.request_created |
| PrivacyRequestExtensionEmail / PrivacyRequestOutcomeEmail | extendSla / decidePrivacyRequest, applyCorrection | requester | no | privacy.request_extended / privacy.fulfilled, privacy.rejected, privacy.correction_applied |
| Digests (worker HTML) | weekly-digest · payingit-sync (amounts with surcharges, corrections and claims) · error-digest | `weekly_digest` (the first two) · `error_critical` | YES | worker.weekly_digest · worker.payingit_sync_dryrun |
| Own reminder rule (worker HTML) | workers/reminders.ts | whoever the rule names | on `/admin/business/reminders` | reminder.fired |
| ErasedResubmissionAdminNotice (inline) | a form comes in from someone who was erased earlier | recipientsFor('privacy_request') | YES | — |

Every mail leaves through `src/lib/mailer.ts` (the workers have a copy). In production it goes to the person. Everywhere
else it goes to the mailbox in `MAIL_REDIRECT_TO`, with the real address in the subject, or it is held back when that is
empty. Production means `APP_ENV=production`, or `VERCEL_ENV=production` when `APP_ENV` is not set.

`sendEmail()` writes the `email_messages` rows itself, one per person, cc included: `sent`, `failed` (this person missed
it) or `suppressed` (held back or sent to the test mailbox; a delivery report does not change it).
When the service refuses a mail to several people, everybody gets a mail of their own and each row keeps the id of that
mail, so a bounce marks only that person. `recordEmailMessage()` right after it adds what the mail was about. That needs
the id of a mail that left; give `sendEmail()` the same thing as `about` and a refused mail is named too. Not in line with
the heading yet:

- No row at all: mail sent by a worker (plain HTML).
- A row without the chef or klant it was about: a mail through the assistant to an address that is neither.
- A row with the name "Overig": a refused mail whose caller gave no `about`.

## 4.2 — In-app notifications (table `notifications`, PR-CHEF-0 creates, PR-CHEF-9 builds UI)

Each notification has: `userId`, `type`, `title`, `body`, `actionUrl`, `entityType`, `entityId`.
Written by `createNotification()` or, when it may also reach the phone, `notifyUser()`
(`src/lib/integrations/notifications.ts`). The last table says for whom an office bell is. An event name there means: the
people set for that event on `/admin/system/notifications`, and with nobody set every active owner (exceptions: Part 4.4).
A notification is kept for a year, read or not; then the retention job removes it, when that is switched on (§3.3).

**Chef**

| Type | Triggered by | actionUrl |
|---|---|---|
| `shift_proposed` | proposePlacement | /chef/shifts/[placementId] |
| `week_published` | publishDraftsForPeriod | /chef |
| `shift_confirmed` | placement → confirmed, or a spoed claim | /chef/shifts/[placementId] |
| `shift_reminder_<tier>` | cron shift-reminders (24 h, 2 h, 15 min) | /chef/shifts/[placementId] |
| `shift_cancelled` | cancelShift, or an approved klant cancel request | /chef/shifts |
| `offer_withdrawn` | the office takes back an offer that has no answer yet | /chef/shifts |
| `shift_changed` | updateShift: something changed, or the chef has to answer again (then with push) (§1.11) | /chef/shifts/[placementId] |
| `office_message` | sendOfficeMessage, visible to the chef (§1.12); with push, without the text | /chef/shifts/[placementId] |
| `replacement_handover` | chefValtUit or taken off by the office, with push, not after a no-show | /chef/shifts |
| `shift_filled` | someone else claimed the spoed shift | /chef/open |
| `hours_ready_to_submit` | worker creates draft hours | /chef/hours/[placementId] |
| `hours_signed` / `hours_rejected_by_klant` | klant signs / rejects | /chef/hours |
| `hours_approved` / `hours_rejected_by_admin` | admin approves / rejects | /chef/hours |
| `hours_reminder` / `hours_reminder_chef` | assistant / worker | /chef/hours/[placementId] |
| `chef_invoice_decision` | decideChefInvoice (§1.31) | /chef/facturen |
| `chef_request_decision` | decideExpenseClaim / decideVacationRequest (§1.32) | /chef/declaraties |
| `chef.bulk_message` | group message (§1.35) | /chef |
| `board_new_post` | announceBoardPost | /chef/board |
| `availability_reminder` | assistant / worker | /chef/availability |
| `document_expiring_soon` / `document_expired` | worker document-expiry (§1.39) | /chef/documenten |
| `document_refused` | refuseDocument (§1.39) | /chef/documenten |
| `reminder` | worker reminders, a rule that tells the chef | /chef/documenten for an own paper, else /chef |
| `onboarding_nudge` | cron onboarding-nudge | /chef/onboarding, or /chef/documenten when only the copy of the ID is missing |

**Klant**

| Type | Triggered by | actionUrl |
|---|---|---|
| `chef_proposed` | proposePlacement | /client/shifts/[shiftId] |
| `week_published` | publishDraftsForPeriod | /client |
| `shift_confirmed` | placement → confirmed, or a spoed claim | /client/shifts/[shiftId] |
| `shift_cancelled_by_chef` | chef cancels | /client/shifts/[shiftId] |
| `chef_unavailable` | chefValtUit or taken off by the office, a no-show included: neutral, without the reason | /client/shifts/[shiftId] |
| `shift_changed` / `shift_cancelled` | updateShift / cancelShift (§1.11, §1.6) | /client/shifts/[shiftId] |
| `office_message` | sendOfficeMessage, visible to the klant (§1.12) | /client/shifts/[shiftId] |
| `arrival_nearby` | chef is close by (flag) | /client/shifts/[shiftId] |
| `hours_to_sign` | chef submitHours, or signed hours that the office changed | /client/shifts/[shiftId]/hours |
| `hours_reminder` / `hours_reminder_klant` | assistant / worker | /client/shifts/[shiftId]/hours |
| `hours_rejected_by_admin` | admin rejects | — |
| `rating_pending` | approveHoursRow | /client/shifts/[shiftId]/rate |
| `client_shift_change_decided` | decideShiftChangeRequest, or saving the shift with the request (§1.11) | /client/shifts/[shiftId] |
| `request_fulfilled` | markFulfilledByShift, only for a klant with a login (§1.30) | /client/shifts/[shiftId] or /client/requests |
| `invoice_sent` / `invoice.reminder` | sendInvoice / cron invoice-reminders or the button "Verstuur herinnering" | /client/invoices/[id] · /client/invoices |
| `client_onboarding_nudge` | cron onboarding-nudge | /client/onboarding |

**Owner / office**

| Type | Triggered by | For | actionUrl |
|---|---|---|---|
| `lead.mail_failed` | mailOfficeAboutLead reached nobody by mail, and no bell either (§1.7, §1.16) | every active owner | /admin/business/inbox/[kind]/[id] |
| `shift_cancelled_by_chef` | chef cancels (§1.27) | everyone in the office with `shifts.write`, with push | /admin/business/shifts/[id] |
| `offer_accepted` / `offer_declined` | a chef answers a proposal (§1.6) | everyone in the office with `shifts.write`, with push when the shift starts within 24 hours | /admin/business/shifts/[id] |
| `offer_refused_working_time` | a chef says yes and the working time refuses it (§1.6) | `shift_alert` | /admin/business/shifts/[id] |
| `offer_expired` | cron offer-expiry (§1.6) | `shift_alert` | /admin/business/shifts/[id] |
| `shift_interest` / `shift_question` | chef on /chef/open (§1.34) | `shift_alert` | /admin/business/shifts/[id] |
| `emergency_claimed` | claimEmergencyShift (§1.33) | `shift_alert` | /admin/business/shifts/[id] |
| `shift_signal` | chef sends a signal during a shift | `shift_alert`, with push when urgent | /admin/business/shifts/[id] |
| `arrival_nearby` | chef is close by (flag) | `shift_alert` | /admin/business/shifts/[id] |
| `clockout_issue` / `clockout_digest` | submitReview / cron clockout-digest | `client_signal` | /admin/business/shifts/[id] · /admin/business/hours |
| `rating_follow_up` | low klant rating (flag `RATING_FOLLOWUP_ENABLED`) | `client_signal` | /admin/business/shifts/[id] |
| `client_portal_request` | klant sends a request in the portal (§1.7) | `client_portal_request` | /admin/business/inbox/client/[id], or /admin/business/inbox when it repeats |
| `client_request_withdrawn` | klant takes a request back (§1.11) | `client_portal_request` | /admin/business/inbox/client/[id] |
| `client_shift_change_requested` | klant asks to change or cancel a shift (§1.11) | `client_portal_request` | /admin/business/inbox |
| `invoice.needs_person` | a late invoice that gets no reminder any more (§1.30 step 11), once in 30 days per invoice | `client_signal` | /admin/business/invoices/[id] |
| `company_account_changed` | another account number in our company details (§1.31) | every active owner | /admin/business/bedrijfsgegevens |
| `chef_invoice` | chef sends an invoice | `chef_request` | /admin/business/chef-invoices/[id] |
| `chef_request` | chef sends an expense or holiday request | `chef_request` | /admin/business/chef-requests |
| `client_onboarding_completed` | klant finishes onboarding | `client_signal` | /admin/business/clients/[id] |
| `onboarding_nudge_summary` | cron onboarding-nudge | `client_signal` | /admin/business |
| `inbound_message` | inbound mail webhook | the members of the inbox; nobody there: `inbound_message` | /admin/business/berichten |
| `reminder` | worker reminders (own rules) | whoever the rule names | /admin/business or the chef page |
| `daily_briefing` | cron daily-briefing | `morningReaders()`: who is chosen in the settings, or else the first owner | /admin/business, without `cockpit.read` /admin/planning |
| `ai_preplan` | cron ai-preplan | `firstOwner()` | /admin/business/roster/planbord |
| `ai_memory_proposal` | cron ai-memory-mining | the person whose chat it was, with only the number of proposals | /admin/assistant/geheugen |
| `watchdog_stale_shift` / `watchdog_silent_chef` / `watchdog_low_rating` | cron ai-watchdog | `shift_alert` · `shift_alert` · `client_signal` | the shift or the chef page |
| `ai_breaker_alert` / `ai_budget_alert` / `ai_unknown_model` | assistant paused, budget (nearly) used, or a model without a price | `assistant_alert` | /admin/system |
| `ai_no_credit` / `ai_bad_key` / `ai_over_budget` | the supplier refuses: no credit, a key that no longer works, or the monthly limit is reached | `assistant_alert` | /admin/assistant |
| `ai_bad_request` / `ai_other_conversation` | the supplier cannot read a question, or does not take a stored chat back | `assistant_alert` | /admin/assistant |
| `system_health` | health alarm, cron health-check (§3.3) | `error_critical` | /admin/system/health |
| `privacy_request` | somebody who was erased sends in a form again, and the mail about it did not leave (§1.15) | `privacy_request` | /admin/business/inbox/[kind]/[id] |
| `erasure_r2_failure` | a file could not be removed during an erasure | the person who ran it | /admin/system/privacy-requests/[id] |

The bells about news of a shift (`offer_withdrawn`, `shift_changed`, `office_message`, `chef_unavailable`, and
`shift_cancelled` for the klant) come from one place, `tellShiftNews()` in `src/lib/domain/shift-news.tsx`, and wait
behind `SHIFT_NEWS_CHEF_ENABLED` and `SHIFT_NEWS_CLIENT_ENABLED`; `replacement_handover` waits behind
`REPLACEMENT_HANDOVER_ENABLED`. That function gives back who was told and who was not, and the page shows those names.
After the end of a shift nothing goes out about a change or a chef who dropped out.

On `/admin/notifications` a message is a link only when the reader may open that page (`mayOpen()`).

No bell exists for: hours that wait for approval, a profile change request, a new privacy request (mail) and a new
document. Look on the dashboard or the page itself.

## 4.3 — Outbox events (table `integration_outbox`, PR-CHEF-0)

Event types double as future webhook event names (PR-CHEF-FUT).

| eventType | Provider | Trigger | Idempotency key format |
|---|---|---|---|
| `chef.updated` | internal | saveProfile (chef) | `chef.updated:<chefId>:<timestamp>` |
| `client.updated` | internal | saveClientProfile · approved change request, when a value was written | `client.updated:<clientId>:<timestamp>` · `client.updated:<clientId>:change:<requestId>` |
| `placement.cancelled_by_chef` | internal | chef cancels | `placement.cancelled_by_chef:<placementId>:<timestamp>` |
| `hours.submitted` | internal | submitHours | `hours.submitted:<hoursId>:<timestamp>` |
| `hours.client_signed` | internal | klant signs | `hours.client_signed:<hoursId>` |
| `hours.client_rejected` | internal | klant rejects | `hours.client_rejected:<hoursId>:<timestamp>` |
| `board.new_post` | web_push | announceBoardPost | `board.new_post:<postId>` |
| `notify.push` | web_push | notifyUser with push | `notify.push:<notificationId>` |
| `notify.whatsapp` | whatsapp | notifyUser with a WhatsApp template | `notify.whatsapp:<notificationId>` |

Who empties it: `workers/deliver-outbox.ts` marks `internal` rows as sent (they are breadcrumbs, nothing is called),
`/api/cron/deliver-push` sends `web_push` and `whatsapp`. A row that nobody receives (a provider without a link, a
channel that is off) ends as `skipped` with the reason. Failed rows: `/admin/business/integrations/outbox`.

## 4.4 — Notification routing (`notification_routes` table, PR-F1 — admin events only)

Event keys (`src/lib/notifications.ts`), all editable on `/admin/system/notifications`:
- Intake: `chef_submission_received` · `client_submission_received` · `client_portal_request`
- Hours: `hours_signed` · `hours_admin_force_approve_needed`
- Privacy: `privacy_request`
- System: `weekly_digest` · `error_critical`
- Bell only: `chef_request` · `shift_alert` · `client_signal` · `inbound_message` · `assistant_alert`
- Per form (§1.21): `form:client-request` · `form:contact` · `form:chef-apply`

`recipientsFor()` gives the mail addresses for an event, `officeUserIds()` / `tellOffice()` the same people for the bell.
`firstOwner()` is for work in one person's name: the active owner with the oldest account.

- **Their own switch.** Everybody at the office can switch an event off for themselves on
  `/admin/account/instellingen` (`notification_prefs`). It counts for the mail and for the bell, also for lists that are
  not on this page, such as everybody who may plan (`whoWants()`), and for a form (§1.21). A switch never leaves a
  message without a reader: when nobody on the list has it on, the owners who have it on get it, else all owners.
  `privacy_request` and `error_critical` cannot be switched off.
- **Nobody set** means every active owner. For `error_critical` it is every active super admin, for `privacy_request` both.
- **Switched off** means nobody. Only a new lead always gets through: when no mail about it left, the owners get a bell.
- An address whose account is disabled does not count. An address without an account gets the mail but has no bell; when
  that leaves nobody for the bell, it goes to the people who get it when nobody is set.
- `MAARTEN_EMAIL` and `JEZZA_EMAIL` only count here when no such account exists. Nobody at all: a row in `error_log`.
- A change works within a minute. The page shows per event who gets it now.

Two flows borrow a key: a chef cancelling (§1.27) and a chef profile change request (§1.28) both go to the recipients
of `chef_submission_received`. `weekly_digest` is for the digest of Monday and the payout mail of Friday,
`error_critical` for the health alarm and the daily error digest (§3.3).

## 4.5 — Klant email routing seam (`recipientsForClient()`, PR-KLANT-0)

The single path for klant transactional email. No new call site may hard-code
`client.email` — all route through here. `src/lib/domain/client-recipients.ts`.

```
recipientsForClient(clientId, eventKey): Promise<string[]>
  = resolveRecipients(clientId, eventKey).to ; resolveRecipients() also gives the reason:
    contact · billing_address · main_address · switched_off · no_address
  1. klant muted this event (§1.20)?          → []
  2. client_contacts with the right role and receives_notifications = true → those addresses
  3. nobody found                             → [client.email], else [client.billingEmail]
     (finance events the other way round: billingEmail first)
  A field may hold more than one address; what is no address is left out.
```

| eventKey | Contact role(s) | Fallback | Klant can mute |
|---|---|---|---|
| `chef_proposed` | planning, onsite | client.email | yes |
| `shift_confirmed` | planning, onsite | client.email | yes |
| `hours_ready_to_sign` | hours_approval | client.email | yes |
| `hours_approved` | hours_approval, finance | client.email | no |
| `hours_admin_rejected` | hours_approval | client.email | no |
| `billing_email_changed` | finance | client.billingEmail | no |
| `invoice_sent` | finance | client.billingEmail | no |
| `client_shift_change_requested` | planning, emergency | client.email | yes |
| `rating_pending` | planning | client.email | yes |
| `generic` | — | client.email | no |

Two mails do not go through the seam: BillingEmailChangedKlantEmail (to the OLD address, on purpose) and the 5-day
reminder of `workers/hours-reminders.ts`, which looks up the contact and checks the mute itself.

`client_contacts` (roles: planning · onsite · finance · hours_approval · emergency · general_contact ·
signing_authority; the last two get no mail by themselves) is filled by the klant on `/client/onboarding`, by
`scripts/import-debiteuren.ts` and by the office. The office sees and changes the contacts on the page of the klant
(`saveClientContact`, `removeClientContact`, guard `clients.write`), with for every mail who gets it and why
(`mailRoutes()` in `src/lib/domain/client-contacts.ts`, on top of `resolveRecipients()`). All contacts of all klanten:
`/admin/business/clients/contacten`. The assistant has `clients.contacts` and `clients.save_contact`.
AI playbook: `docs/ai/workflow-playbooks/client-contact-routing.md`.

## 4.6 — Comment visibility model (`placement_comments`, PR-KLANT-0)

`placement_comments` (migration 0020) replaces `placements.notes` blobs
for all multi-actor comments. Each row carries an explicit `visibility`.

| visibility | Who reads it (via `listVisibleComments`) |
|---|---|
| `internal` | admin only |
| `client_visible` | admin + the owning klant |
| `chef_visible` | admin + the chef on that placement |

- `author_kind` enum: client · admin · chef · system
- `body` CHECK: 1–1000 chars · trimmed · plain-text (never `dangerouslySetInnerHTML`)
- `metadata jsonb` reserved for future AI (summaries, sentiment, thread ids)
- visibility filter happens IN THE QUERY, ownership verified BEFORE it.

> AI rule (`docs/ai/rag-source-catalog.md`): never read `placements.notes`
> for klant-facing answers — use `placement_comments WHERE visibility='client_visible'`.

---

# Part 5 — Linkage checklists (use these when adding a new feature)

## ☐ Adding a new server action that mutates state

- [ ] First line = the guard: `requirePermission(resource, action)` for the office (the permission must exist in `src/lib/rbac/catalog.ts`), `requireAuth()` + entity via `session.user.id` for the portals
- [ ] Use atomic `UPDATE … WHERE id=? AND status='<expected>'` — reject if 0 rows
- [ ] INSERT into `audit_log` with a stable action key (`<resource>.<action>`)
- [ ] If state change should trigger external system → `enqueueIntegrationEvent()` with idempotency key
- [ ] If user should know → `createNotification(targetUser, ...)`
- [ ] If transactional email → `sendEmail()` + `recordEmailMessage()`
- [ ] If admin routable email → `recipientsFor(eventKey)` then loop
- [ ] A new event key for the office → also a line in `WAYS` in `src/lib/notifications.ts` (mail, bell or both) and a sentence in `EVENT_LABELS`
- [ ] If it is news about a shift → an event in `src/lib/domain/shift-news.tsx`, so the page can say who was told
- [ ] Add to WORKFLOW.md Part 3 (Wiring map)
- [ ] Add new audit/notification/outbox keys to Part 4 (Event map)
- [ ] If new workflow → add a Part 1 entry (Part 2 only for a design that is not built)
- [ ] If new tool the AI should later use → add to `docs/ai/tool-contracts/`

## ☐ Adding a new email template

- [ ] Wrap with `EmailLayout` from `src/emails/_layout.tsx`
- [ ] Use `styles.h1/.para/.button` from `_layout.tsx`
- [ ] Define `recipientKind` if reused across kinds
- [ ] Always call `sendEmail()` + `recordEmailMessage()` together
- [ ] Promise no term, amount or replacement that is not in `src/lib/company-rules.ts`
- [ ] Add to WORKFLOW.md Part 4.1 table and to `docs/EMAIL_TEMPLATES.md`
- [ ] Mention in MEMORY.md if it's a major comms surface

## ☐ Showing, reading or counting a date

The servers run in UTC, the work is in Dutch time.

- [ ] In `src/`: only through `src/lib/dutch-time.ts`. Show with `formatDutchDay` / `formatDutchTime` /
      `formatDutchDateTime` / `formatDutchRange`, read a typed time with `parseDutchDateTime`, count days with day keys
      (`amsterdamDayKey`, `addDaysToKey`, `daysBetweenKeys`), take the edges of a day from `getDutchDayRange` or
      `getDutchPeriod`. ESLint reports a date that is shown or counted by hand
- [ ] A form in the office reads a time with `readTypedTime()` (`src/app/(admin)/admin/business/typed-time.ts`). It
      refuses a time that does not exist, in the night the clock goes forward, with a sentence for on the form
- [ ] In SQL and in `workers/` (they cannot import `@/`): `(column AT TIME ZONE 'Europe/Amsterdam')::date`; today is
      `(now() AT TIME ZONE 'Europe/Amsterdam')::date`, never `current_date`
- [ ] A shift belongs to the Dutch day it starts on, also when it ends after midnight

## ☐ Adding a new DB table

- [ ] Define in `src/lib/db/schema.ts`
- [ ] Run `npm run db:generate -- --name <feature>` for migration
- [ ] Inspect generated SQL — check FK cascades + indexes
- [ ] Apply via `npm run db:migrate` (after local test)
- [ ] Update MEMORY.md schema state
- [ ] Add type exports at bottom of schema.ts (`export type Foo = typeof foo.$inferSelect`)
- [ ] Consider retention policy → add row to `retention_policies` seed

## ☐ Adding a new worker

- [ ] Only database and mail → a script in `workers/`, with the `_lib.ts` patterns for the DB connection, that ends with exit code 0 or 1
- [ ] Needs `@/` code → a route `/api/cron/<name>` that answers JSON with `ok`. The supervisor calls it itself, no file in `workers/`
- [ ] Idempotent — running twice must be safe
- [ ] Logs structured (JSON) to stdout
- [ ] Add to `JOBS` in `workers/supervisor.ts` (`script` or `route`, with a Dutch `label`) — a job or cron route that nothing calls never runs
- [ ] Run `npm run docs:state` so `docs/STATE.generated.md` shows it
- [ ] Add to WORKFLOW.md Part 3.3

## ☐ Adding a new integration

- [ ] Decide: real API or CSV adapter
- [ ] Add to `integration_connections` (rows seeded for known providers; UI in admin)
- [ ] All output via `integration_outbox` — never direct API call from a transaction
- [ ] Workers consume outbox by `provider` field
- [ ] External IDs in `external_refs`
- [ ] Add to /admin/business/integrations control room
- [ ] Document tool contract in `docs/ai/tool-contracts/integration-tools.md`

---

# Part 6 — Quick-reference indexes

Tables, scheduled jobs, AI tools, smokes and feature flags are not listed here: they are generated from the code into
[`docs/STATE.generated.md`](docs/STATE.generated.md).

## All current routes

```
Public marketing:
  / · /sollicitatie · /horeca-personeel-aanvragen · /contact-us · /aanmelden · /work-with-us
  /aanvragen → /horeca-personeel-aanvragen (permanent redirect)
  /privacybeleid · /privacy-chef · /privacy-klant · /algemene-voorwaarden · /<service pages> (folders in src/app/)

Auth:
  /login · /verify · /verify-2fa
  /login/forgot-password · /login/lost-2fa
  /recover/password · /recover/2fa

Office (each page checks its own permission, Part 3.1):
  /admin · /admin/notifications · /admin/assistant · /admin/assistant/{acties,geheugen} · /admin/planning
  /admin/account/{2fa,setup,setup/password,setup/2fa,setup/codes,2fa/disable,instellingen}
  /admin/business · /admin/business/inbox[/kind/id] · /admin/business/agenda · /admin/business/berichten
  /admin/business/chefs[/id] · /admin/business/chefs/{new,bericht,documenten}
  /admin/business/clients[/id] · /admin/business/clients/{new,contacten}
  /admin/business/shifts[/id] · /admin/business/shifts/new · /admin/business/shifts/[id]/{bewerken,dispute}
  /admin/business/spoed · /admin/business/roster · /admin/business/roster/planbord · /admin/business/overpromise
  /admin/business/hours[/id] · /admin/business/payroll · /admin/business/invoices[/id]
  /admin/business/chef-invoices[/id] · /admin/business/chef-requests · /admin/business/betalingen
  /admin/business/tarieven · /admin/business/toeslagen · /admin/business/money-assumptions
  /admin/business/bedrijfsgegevens
  /admin/business/insights · /admin/business/reporting
  /admin/business/{board,forms,forms/[slug],reminders,instellingen,team,team/[id],integrations,integrations/outbox}

Admin templates (PR-KLANT-4):
  /admin/business/templates · /admin/business/templates/new · /admin/business/templates/[id]

System (super_admin):
  /admin/system
  /admin/system/{users,users/new,users/[id],roles,errors,audit,webhooks,webhooks/[id],emails,inboxen,notifications,health}
  /admin/system/privacy-requests · /admin/system/privacy-requests/new · /admin/system/privacy-requests/[id]
  /admin/system/retention

Chef portal:
  /chef · /chef/shifts · /chef/shifts/[placementId] · /chef/open · /chef/availability · /chef/calendar
  /chef/hours · /chef/hours/[placementId] · /chef/earnings · /chef/money · /chef/declaraties · /chef/facturen
  /chef/profile · /chef/profile/compleet · /chef/documenten · /chef/onboarding
  /chef/board · /chef/notifications · /chef/privacy

Klant portal:
  /client · /client/shifts · /client/shifts/[shiftId] (hub) · /client/week · /client/calendar
  /client/shifts/[shiftId]/hours · /client/shifts/[shiftId]/rate · /client/hours (with CLIENT_PORTAL_NEW_ENABLED)
  /client/request · /client/requests · /client/templates · /client/invoices · /client/invoices/[id]
  /client/profile · /client/onboarding · /client/notifications · /client/privacy

API routes, downloads and calendar feeds: Part 3.2.
```

## All current emails

Templates in `src/emails/`. Who gets them and when: Part 4.1.

```
Sign-in:   MagicLinkEmail · PortalInviteEmail · RecoveryEmail
Planning:  ShiftProposedEmail · ChefProposedKlantEmail · ChefWeekPlanningEmail · KlantWeekPlanningEmail
           ShiftConfirmedChefEmail · ShiftConfirmedClientEmail
           ShiftCancelledByChefClientEmail · ShiftCancelledByChefAdminEmail · ShiftNewsEmail
           ClientChangeRequestAdminEmail · ClientChangeRequestOutcomeKlantEmail
Hours:     HoursSubmittedKlantEmail · HoursSignedChefEmail · HoursSignedAdminEmail · HoursRejectedByKlantChefEmail
           HoursApprovedChefEmail · HoursApprovedKlantEmail · HoursRejectedByAdminEmail
           HoursReminderChefEmail · HoursReminderKlantEmail · RatingPendingKlantEmail
Money:     InvoiceKlantEmail · BillingEmailChangedKlantEmail (→ OLD billing address)
Privacy:   PrivacyRequestReceivedAdminEmail · PrivacyRequestOutcomeEmail · PrivacyRequestExtensionEmail
Other:     OwnerMessageEmail · ProfileDataRequestEmail · DocumentRefusedEmail
+ inline-React, written in the action itself: see the rows marked "(inline)" in Part 4.1
```

## All current audit actions

Checked against the code. To list them yourself: search `src/` and `workers/` for `action: "` and `` action: ` ``.

```
Sign-in and accounts
  auth.signin · auth.password_signin · auth.password_set · auth.password_reset · auth.rate_limited
  auth.password_signin_failed (no user id; resourceId is the account, if it exists)
  auth.totp_enrolled · auth.totp_verified · auth.totp_verify_failed · auth.totp_rate_limited
  auth.totp_disabled · auth.totp_disable_rejected · auth.totp_reset_by_admin · auth.totp_recovery_used
  auth.recovery_requested · auth.recovery_code_failed · auth.invite_rejected
  portal.invite · portal.invite_email_failed · users.activate · users.disable · users.invite_internal
  users.email_changed_by_admin · user.roles_updated · user.permission_set · role.created
  role.permissions_updated · rbac.escalation_blocked · impersonation.start · impersonation.stop
  user_settings.updated

Intake, chefs, klanten
  intake.triaged · intake.rejected · intake.linked · intake.duplicate · intake.fulfilled_by_shift
  client.portal_request_submitted · client_submission.cancelled_by_client
  chefs.create · chefs.update · chefs.contact_updated · chefs.intel_updated · chefs.owner_tags_updated
  chefs.whatsapp_toggled · chefs.bulk_message_sent · chefs.bulk_invited · chefs.papers_updated
  chef.profile_updated · chef.profile_change_requested · chef.profile_change_approved · .profile_change_rejected
  chef.onboarding_draft_saved · chef.onboarding_submitted
  chef.availability_updated · .availability_range_updated · .availability_repeat_week · .availability_confirmed
  chef.work_preferences_updated
  chef_documents.upload_requested · .approved · .refused · .reopened · .deleted · .expiry_warned · .expired_auto
  client_documents.upload_requested
  clients.create · clients.update · clients.update_type · clients.briefing_updated · clients.intel_updated
  clients.favorite_chef · clients.unfavorite_chef · clients.block_chef · clients.unblock_chef
  clients.contact_saved · clients.contact_removed
  client.profile_updated · client.change_requested · client.change_approved
  client.change_rejected · client.template_change_requested · client.onboarding_draft_saved
  client.onboarding_submitted
  contact_logs.created · profile_data_request.created · saved_search.created · saved_search.deleted

Shifts and placements
  shifts.create · shifts.updated · shifts.update_notes · shifts.cancelled · shift.completed
  placements.draft_removed · placements.drafts_cleared
  placements.propose · placements.publish · placements.chef_accepted · placements.chef_rejected
  placements.confirmed (also .accepted · .rejected · .cancelled when the office sets it)
  placements.chef_cancelled · placements.chef_valt_uit · placements.chef_return_signal · placements.emergency_claimed
  placements.asked_again · placements.agreed_to_change · placements.client_confirmation_resent
  placements.compliance_override · placements.margin_override · placement.completed · placement.shift_reminder
  placement_comments.created · match_intel.upsert
  client_shift_change.change_requested · .cancel_requested · .approved · .rejected
  shift_templates.created · .generated · .exception_added · .exception_removed · .activated · .paused
  escalation.resolved · escalation.stood_down · escalation.reopened
  agenda_event.created · .completed · .cancelled · .reopened · .moved · .reassigned · .checked · agenda.quick_belofte
  dashboard.signal.snooze · dashboard.signal.dismiss · ratings.created · ratings.internal_created

Hours and money
  shift_hours.draft_created · .submit · .client_signed · .client_rejected · .admin_approved · .admin_rejected
  shift_hours.admin_edited · .corrected · .voided · .reminder_chef · .reminder_klant
  payroll_batches.created · payroll_batches.exported · payroll_batches.cancelled
  invoices.generated · .extended · .line_added · .line_removed · .order_number_set · .issued · .sent · .sent_by_hand
  invoices.payment_added · .payment_reversed · .credit_made · .voided
  invoices.dispute_opened · .dispute_closed · .reminder_sent · .reminders_paused · .reminders_resumed
  chef_invoice.submitted · .approved · .rejected · .paid
  betaalbatches.created · .file_generated · .marked_paid · .cancelled
  chef_expense_claim.created · .approved · .rejected · .sell_amount_changed · .settled_outside · .settled_outside_undone
  chef_vacation_request.created · .approved · .rejected
  surcharge_rules.upserted · surcharge_rules.deleted
  business_settings.rate_card_updated · .company_details_updated · .money_assumptions_updated · .updated · settings.update

Privacy and retention
  privacy.request_created · .request_claimed · .identity_verified · .message_logged · .request_extended
  privacy.request_withdrawn · .fulfilled · .rejected (PR-AVG-1) · privacy.consent_withdrawn
  privacy.export_generated · .export_download_link_created · .correction_applied · .erasure_executed
  privacy.erasure_partial (PR-AVG-2) · privacy.erasure_replayed (after a restore)
  retention.purge_executed · .outbox_pruned · .ai_embeddings_pruned · .ai_threads_pruned · .notifications_pruned
  retention.ai_undo_emptied · .ai_facts_pruned · .office_reminders_pruned · .rate_limits_pruned · .reports_pruned
  retention_policies.updated (PR-AVG-3)

Assistant, messages, system
  ai.tool_invoked · ai.tool_completed · ai.tool_blocked · ai.tool_failed · ai.tool_undone
  ai.cv_suggestions_written
  ai.cv_unreadable · ai.cv_failed · dossier.note_added · dossier.note_removed · dossier.old_notes_copied
  inbound_messages.handled · inbound_messages.reopened · board_post.created · .deleted · .pin
  forms.section_created · .section_deleted · .field_created · .field_updated · .field_deleted · .published
  notification.route_updated · inboxes.created · .deleted · .access_granted · .access_revoked
  reminder_rule.created · .updated · .toggled · .deleted
  reminder.fired · .delivery_failed · .skipped_empty · .error · availability_reminder.sent
  integration.outbox_delivered · integration.outbox_retried · webhook.replay · metrics_snapshot.run
  worker.payingit_sync_dryrun · worker.weekly_digest

One-off scripts (imports: §1.37)
  chefs.import · chefs.import_profiles · chefs.import_photos · chefs.import_pair_history · chefs.backfill_joined_at
  clients.import · clients.import_briefings · profiles.import_knowledge · ops.import_legacy_archive
  shifts.import_old_system · placements.import_old_system · shift_hours.import_old_system · shifts.undo_import_old_system
  privacy.rawpayload_redacted

In the code, but no screen or job reaches them today
  escalation.opened (§1.33)
  facts.saved · .accepted · .refused · .withdrawn · .undone (`src/lib/domain/facts.ts`: rules and facts about a chef or klant)
```

No audit row today: accepting the data-use text (`consent_log` is the record, §1.29), raising a hand
(`shift_interests` is the record, §1.34) and the payment reminders (`invoices.reminderCount`, §1.30).

---

# Part 7 — Cross-reference index (PR-KLANT-DOCS)

The one-stop map: **workflow ↔ route ↔ server action ↔ email ↔ notification ↔
migration ↔ AI playbook**. Use it to find where to fix or extend a behavior.
The klant phase is indexed here; for every other workflow, start at its section in
Part 1 (each one names its route, function, mails and audit keys).

## 7.1 — Klant phase (PR-KLANT-0…5)

| Workflow | Route(s) | Server action(s) / domain | Email(s) | Notification | Migration | AI playbook |
|---|---|---|---|---|---|---|
| Shift hub (canonical) §1.9 | `/client/shifts/[shiftId]` | `clientPlacements` · `clientShiftStatus` → `getClientShiftLabel` · `listVisibleComments` | — | — | 0020 | client-shift-hub.md |
| Profile editing §1.10 | `/client/profile` · admin `clients/[id]` | `saveClientProfile` · `requestClientChange` · `approve/rejectClientChange` → `decideClientChange` | BillingEmailChangedKlantEmail + inline | — | 0021 | client-profile-change.md |
| Retract submission §1.11 | `/client/requests` | `cancelSubmission` → `cancelClientSubmission` | inline admin notify | client_request_withdrawn | 0022 | client-request-cancellation.md |
| Shift change/cancel §1.11 | `/client/shifts/[shiftId]` · admin `inbox` · `shifts/[id]/bewerken` | `requestShiftChangeAction` / `requestCancelAction` → `createShiftChangeRequest` · `decideShiftRequest` → `decideShiftChangeRequest` · `save` → `updateShift` | ClientChangeRequestAdminEmail · ClientChangeRequestOutcomeKlantEmail · ShiftNewsEmail | client_shift_change_requested · client_shift_change_decided · shift_changed · shift_cancelled | 0022 | client-shift-change-request.md |
| Chef preview + comments §1.12 | hub + admin `shifts/[id]` | `proposePlacement` · `sendChefComment` · `replyComment` → `sendOfficeMessage` · `getMatchReasonsForPlacement` | ChefProposedKlantEmail + inline · ShiftNewsEmail | chef_proposed · office_message | (0020 comments) | chef-preview-comment.md |
| Recurring templates §1.13 | admin `templates[/new,/[id]]` · `/client/templates` | `createTemplate` · `add/removeException` · `toggleActive` · `requestTemplateChange` · worker `generate-recurring-shifts` | template-change inline | — | 0023 | recurring-shift-template-change.md |
| Rating loop §1.14 | `/client/shifts/[shiftId]/rate` | `submitRatingAction` → `submitRating` (+ `approveHoursRow` trigger) | RatingPendingKlantEmail | rating_pending | 0024 | client-rating-feedback.md |
| Privacy fulfillment §1.15 | admin `/admin/system/privacy-requests[/new,/[id]]` · `/chef/privacy` · `/client/privacy` | `createPrivacyRequest` · `claim/setIdentity/logMessage/extendSla/withdraw/decidePrivacyRequest` · `takeBackAgreement` | PrivacyRequest{ReceivedAdmin,Outcome,Extension}Email | — (mail only) | 0025 | privacy-request.md |
| Privacy export/correct/erase §1.15 (PR-AVG-2) | admin `/admin/system/privacy-requests/[id][/download]` | `previewUserDataExport` · `buildUserDataExport` · `createExportDownloadLink` · `previewCorrection`/`applyCorrection` · `previewUserErasure`/`eraseUserData` · `legalHolds` · `findRows` (privacy-register.ts) · tombstones | (reuses Outcome email) | erasure_r2_failure | 0026 | privacy-request.md |
| Retention purge §1.15 (PR-AVG-3) | worker `workers/retention.ts` · admin `/admin/system/retention` | retention worker (double-gated) · `updatePolicy` · `scripts/seed-retention-policies.mjs` · `scripts/replay-erasure-tombstones.ts` | — | — | (uses 0026 tombstones) | retention-matrix.md · backup-erasure-policy.md |
| Roster + intelligence (Cockpit PR-1) | admin `/admin/business/roster` | `roster-format` (`getShiftHealth`/`getShiftNextAction`/`getShiftWarnings`/`getFillState` + Dutch days, tunable `DEFAULT_ROSTER_SETTINGS`) · `RosterShiftCard` | — | — | (no migration) | — |
| Instellingen hub (Cockpit PR-1.7) | admin `/admin/account/instellingen` | `domain/user-settings` (getRosterSettings/saveRosterSettings, merge-over-defaults) · `integrations/prefs` setPrefs (Meldingen) · `eventsOf()` in `src/lib/notifications.ts` for what the page shows · feeds roster intel + defaultView | — | (per-user notification_prefs toggles) | 0027 user_settings | — |
| Contact routing (seam) | admin `clients/[id]` · `clients/contacten` | `recipientsForClient` · `resolveRecipients` · `mailRoutes` · `saveClientContact` / `removeClientContact` | (all klant mail) | — | 0020 | client-contact-routing.md |

## 7.2 — Seam helpers (one source of truth — touch these, not call sites)

| Seam | File | Used by |
|---|---|---|
| Klant email recipients | `src/lib/domain/client-recipients.ts` | every klant transactional email |
| Visibility-scoped comments | `src/lib/domain/comments.ts` | hub thread + admin reply + chef view |
| News about a shift, and who was told | `src/lib/domain/shift-news.tsx` `tellShiftNews` | every change, cancellation, answer and message about a shift (§1.6, §1.11, §1.12) |
| What stands in the way of a placement | `src/lib/domain/placement-guard.ts` `checkPlacement` | propose, accept, confirm, claim, planbord, publish, open shifts (§1.6) |
| What a klant still has to be billed | `src/lib/domain/invoicing.ts` `collectBillable` | "Te factureren", a new draft, reports (§1.25) |
| Klant shift status labels | `src/lib/client-shift-labels.ts` `clientShiftStatus` | list + hub + week + dashboard |
| Chefs a klant may see on a shift | `src/lib/domain/client-shifts.ts` | list + hub + week |
| Match reasons | `src/lib/domain/matching.ts` `buildReasonsAndWarnings` | admin scoring + klant "Waarom voorgesteld?" |
| Rating visibility | `src/lib/domain/ratings.ts` | admin (all) · chef (from `CHEF_AVERAGE_MIN_COUNT` ratings) · klant (none) |
| Dates and times | `src/lib/dutch-time.ts` | every date on a screen, in a mail or in a file (Part 5) |
| What we promise a klant or chef | `src/lib/company-rules.ts` | assistant + mails |
| What a figure in a report means, such as a filled place | `src/lib/domain/report-definitions.ts` (the worker `metrics-snapshot` repeats the rules) | report screens + dashboard + assistant |
| Template date math | `src/lib/shift-template-format.ts` + worker `AT TIME ZONE` | admin preview + klant view + generation |

## 7.3 — AI assistant tool layer (LIVE — see §1.22)

The assistant is **live**: tools in `src/lib/ai/tools/index.ts` (names in
`docs/STATE.generated.md`), runtime in `src/lib/ai/runtime/**`, background in §1.22, the path of one action in §1.36.
What each tool may do: `docs/ai/tool-contracts/` (start at its `README.md`) · safety envelope `docs/ai/ai-safety-rules.md` ·
what it may see `docs/ai/rag-source-catalog.md` (NEVER read `placements.notes` for
klant-facing answers).

---

## How to update this file

- **Before** opening a PR: add new wiring rows here so reviewers can see linkage.
- **After** PR merges: Part 1 describes what runs. A design that is not built stays in Part 2 with ❌ NOT BUILT; when it ships, move it to Part 1 and leave its old number in the table of Part 2.
- **Section numbers stay**: other documents point to them ("WORKFLOW §1.6"). Add new flows at the end of Part 1.
- **No counts and no lists that the code can produce**: tables, jobs, tools, smokes and flags are in `docs/STATE.generated.md` (`npm run docs:state`).
- **When** an audit action is renamed or removed: search this file + update.
- The "Linkage checklists" (Part 5) are your pre-flight before adding anything new.
