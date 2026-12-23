# Forms, onboarding and reminders

> How a chef applies and fills in their data, how the office changes those forms, and how the reminders work. The flow
> with every step: [WORKFLOW.md](../../WORKFLOW.md), §1.1 and §1.16. The assistant only reads what is missing
> (`onboarding.missing`); it does not fill in a form.

## The funnel (two stages)

```
Stage 1  /sollicitatie  (public, form chef-apply)  → chef_submissions (source 'native_apply')
              │  office triages in /admin/business/inbox → converts to a chef + invites to portal
Stage 2  /chef/onboarding (authenticated, form chef-onboarding) → chefs + chef_field_values + chef_documents
              │  → feeds KPIs (getOnboardingReadiness) + reminders + payroll
```

- **Stage 1** is short + fully admin-editable (all custom fields). It only creates a
  `chef_submissions` row — no sensitive PII. `src/lib/domain/applications.ts`.
  Converting looks first whether somebody like this is already there. Then nobody is made: the office sees the two next
  to each other and says whether it is the same person. `src/lib/domain/new-people.ts`.
- **Stage 2** is the full personal-data form (BSN, IBAN, ID, bank, uploads). It writes the
  chef record. `src/lib/domain/onboarding.ts`.

## Form-builder data model (`src/lib/db/schema.ts`)

- `forms` (slug, title, audience, status, version) — one row per form. `npm run db:seed:forms`
  (`src/lib/db/seed-forms.ts`) makes `chef-apply` and `chef-onboarding`, and for clients `client-request` (the public
  request form, `/horeca-personeel-aanvragen` → `client_submissions`) and `client-onboarding` (`clients` and
  `client_documents`, with its own list `src/lib/forms/client-system-bindings.ts`).
- `form_sections` (form_id, title, sort_order).
- `form_fields` (form_id, section_id, **kind** system|custom, **system_key**, type, key, label,
  required, is_visible, is_sensitive, options, validation, document_type).
- `chef_field_values` — EAV answers for **custom** fields, keyed unique on (chef_id, field_id),
  with typed columns (value_text/number/boolean/date/json + document_id + is_encrypted).

### Hybrid system vs custom (the key invariant)

- **System fields** (`kind='system'`, non-null `system_key`) bind to a typed `chefs`/`chef_documents`
  column via the code-owned registry `src/lib/forms/system-bindings.ts`
  (`SYSTEM_BINDINGS`). The builder may relabel/reorder/require/hide them but **cannot delete or
  retype** them — payroll + typed KPIs depend on them. Enforced server-side in the builder actions.
- **Custom fields** (`kind='custom'`) are fully admin-editable and store answers in `chef_field_values`.

### Field types

`text textarea email phone number date select multiselect checkbox boolean file iban bsn postcode country heading`.
Shared validators (BSN 11-proef, IBAN mod-97, NL postcode, …) live in `src/lib/forms/validation.ts`
and run **both** client- and server-side. File fields resolve to `chef_documents` rows (R2).

## Encryption (special-category PII)

`bsn_encrypted`, `iban_encrypted`, `id_number_encrypted` on `chefs` are **AES-256-GCM** ciphertext via
`src/lib/crypto.ts` (`encryptPii`/`decryptPii`, key `PII_ENCRYPTION_KEY`). Never plaintext in the DB,
never logged, never sent to the client (masked `•••• 1234` echo only). `src/lib/totp.ts` uses the
same cipher; each cipher binds to its own key via a static getter
so the env ref stays inlinable for the edge bundle.

## Checking documents

What a chef uploads waits for the office on "Documenten te controleren" (`/admin/business/chefs/documenten`). Somebody
looks at it, approves or refuses it, and writes the reason with a refusal.

- `DOCUMENT_REVIEW_REQUIRED`: only a copy of an ID that the office approved counts as there. Without it a copy counts as
  soon as it is sent and was not refused.
- `DOCUMENT_CHEF_MESSAGES_ENABLED`: a chef hears that a document was refused, runs out or has run out. Read by the site and
  by the worker `document-expiry`, so it has to be set in both places.

## EAV → KPI contract

Custom-field answers are queryable without joining `form_fields` (denormalized `field_key` + index):

```sql
-- numeric aggregate over a custom field
SELECT avg(value_number) FROM chef_field_values WHERE field_key = 'years_michelin';
-- multiselect containment
SELECT chef_id FROM chef_field_values WHERE field_key = 'cuisines' AND value_json ? 'frans';
```

Sensitive custom fields (`is_encrypted=true`) are NOT KPI-queryable (ciphertext). `getOnboardingReadiness`
(`src/lib/domain/profile-completeness.ts`) scores payroll/identity readiness from the typed `chefs`
columns + document presence; surfaced on Chef 360 (`/admin/business/chefs/[id]`).

## Reminders engine (configurable)

- `reminder_rules` (trigger_type, lead_days, channel, recipients[], recipient_roles[],
  notify_subject_chef, params jsonb, enabled) + `reminder_sends` ledger (idempotency: unique
  (rule_id, chef_id, occurrence_key) + partial unique for null-chef).
- Triggers: `chef_birthday` (annual; Feb-29 → Feb-28 in common years), `id_document_expiry`,
  `certificate_expiry`, `chef_inactivity` (availability staleness), `custom_date` (reserved).
- Worker `workers/reminders.ts` (supervisor cron 06:30 Amsterdam) — dark-launched via
  `REMINDERS_ENABLED` (default off). Admin/planner CRUD at `/admin/business/reminders`.

## Who may change them

Forms need `forms.read` and `forms.write`, reminders `reminders.read` and `reminders.write`. The owner and the planner
have those (`src/lib/rbac/catalog.ts`). A super_admin gives somebody a role on `/admin/system/users/[id]`.

## AVG / privacy

- Erasure (`privacy-erasure.ts`) empties these columns and deletes the answers in `chef_field_values` and the documents.
  What happens per table is in `src/lib/domain/privacy-register.ts`.
- Export (`privacy-export.ts`) includes the subject's own onboarding data — the 3 encrypted fields
  **decrypted for the subject** (art. 20), EAV answers (sensitive decrypted) — never to third parties.
- Consent: sending stage 2 records `gegevensgebruik_chef_v1` + `verwerking_bijzondere_gegevens_chef_v1`.
- All fields: [pii-inventory.md](../privacy/pii-inventory.md).

## Jotform

The site no longer uses Jotform: its buttons go to our own forms (`site.intake` in `src/lib/site.ts`). The addresses
`/api/intake/chef` and `/api/intake/client` only take in what a Jotform form sends when it carries the key in
`JOTFORM_WEBHOOK_SECRET`, in the same inbox. Without that setting they are closed. They can go when somebody has switched
off those forms in Jotform.

## What has to be set

- `PII_ENCRYPTION_KEY` on the site: without it nobody can send in stage 2, because BSN, IBAN and the number of the
  identity document are stored encrypted.
- `REMINDERS_ENABLED` for the worker with the reminders, and the two switches for documents above. Whether they are on, is
  in [MEMORY.md](../../MEMORY.md).
- `npm run db:seed` for the roles and `npm run db:seed:forms` for the forms, in a new database.
