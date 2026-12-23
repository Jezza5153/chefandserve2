# Chef & Serve — Background workers (Railway)

One service on Railway runs `supervisor.ts`, which starts every job on its schedule (Dutch time).
The list of jobs, with schedule and switch, is `JOBS` in `supervisor.ts`. What each job last did is on
`/admin/system/health` in the app.

A job is one of two things:

- a **script** in this folder, for work that only needs the database and mail;
- a **route** of the app (`/api/cron/…`), for work that needs code from `src/`. This folder is
  deployed on its own and cannot import `src/`.

`_run.ts` runs the job and writes the outcome to `business_settings` under `job:<name>`:

| Outcome | When |
|---|---|
| ok | the script stopped with code 0, or the route answered `ok: true` |
| skipped | switched off (`flag`, `offSwitch`, `setting`), or a key is missing and there is no switch |
| failed | any other exit code, HTTP status or missing key. The first failure in a row goes to `error_log` |

## Settings on Railway

Service → Settings → Root Directory: `workers`. Start command: see `railway.json`.

- `DATABASE_URL_UNPOOLED`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`
- `APP_ENV=production`, see "Mail" below. Without it no mail leaves
- `JEZZA_EMAIL`, `MAARTEN_EMAIL`: only used when the database has no active super admin or owner
- `CRON_SECRET` (the same as on Vercel) and `NEXT_PUBLIC_APP_URL`, for every job that is a route
- `OPENAI_API_KEY` for `embedding-refresh`
- the switches named in `JOBS`; a job that is a route needs its switch on Vercel too
- `BACKUP_*`, see below

`WEB_PUSH_ENABLED`, `CHEF_WHATSAPP_ENABLED` and `HEALTH_ALERTS_ENABLED` belong on Vercel only.

## Mail

A script sends with `sendPlainEmail()` and asks `officeRecipients()` who at the office gets it: the people
set on `/admin/system/notifications`, otherwise the active owners (errors: the super admins). That is
`recipientsFor()` of `src/lib/notifications.ts` in SQL.

`_mailer.ts` is an exact copy of `src/lib/mailer.ts`. After a change there:
`cp src/lib/mailer.ts workers/_mailer.ts`. A test compares the two.

Railway does not say whether a deploy is the real one, so `APP_ENV` must:

| `APP_ENV` | `MAIL_REDIRECT_TO` | A mail |
|---|---|---|
| `production` | not used | goes to the person |
| anything else, or empty | an address | goes to that address, with the real one in the subject |
| anything else, or empty | empty | is held back, and the job fails and says so on the health page |

## Running or adding a job

```bash
cd workers && npx tsx supervisor.ts --run-now=weekly-digest
```

This uses the database in your settings. On Railway that is production.

To add one: write the script (exit code 0 or 1) or the route, and add a line to `JOBS` with a Dutch
`label`. Do not import React mail templates or `@/…` here.

## When something stops

`HEALTH_ALERTS_ENABLED=true` on Vercel sends the super admin a mail and a bell, at most once a day per
problem, and one line when it is over. The job `health-check` looks every 15 minutes, and Vercel starts
the same route itself (`vercel.json`), so a stop of this whole service is noticed too. If the database is
away there is a mail, but no line when it is back. If Vercel is down, only a monitor from outside can
tell: point one at `/api/health`.

## Backup

`backup.ts` runs every night at 01:15. It reads all tables, encrypts them (AES-256-GCM), stores one
file in a bucket of its own, fetches that file again, opens it and counts the rows. Then it deletes
files older than 30 days and writes a row in `backup_runs`.

Not in the file: the structure of the database (that is in `drizzle/`), search data (made again by
`embedding-refresh` and `rag-ingest`), and the documents in R2. Tables are read in one go up to about
10 MB; a larger database is read in a few steps, seconds apart. One table that is larger than 64 MB as
text does not fit in one answer from Neon: the job then fails and says so.

### Switching it on

1. Cloudflare → R2: make a bucket only for backups, in the EU, not public. Preferably in another account
   than the documents. Optional: a bucket lock of 14 days, so that a leaked key cannot delete the last backups.
2. Make an API token for that bucket only (read and write).
3. Make the key: `openssl rand -base64 32`. Put it in the password manager **before** you use it, next to
   `PII_ENCRYPTION_KEY` and `TOTP_ENCRYPTION_KEY`. Without the first no backup opens. Without the other two,
   the encrypted fields inside stay unreadable.
4. On Railway: `BACKUP_ENCRYPTION_KEY`, `BACKUP_R2_BUCKET`, `BACKUP_R2_ACCESS_KEY_ID`,
   `BACKUP_R2_SECRET_ACCESS_KEY`, `BACKUP_R2_ENDPOINT` (or `R2_ENDPOINT` for the same account), and last
   `BACKUP_ENABLED=true`.
5. Run it once: `npx tsx supervisor.ts --run-now=backup`. "Reservekopie" on the health page now says "Werkt".

### Restoring

Practise this once after switching on, and then every few months. The script only writes to a database on
the list in `scripts/lib/databases.mjs`, and never to production.

1. In Neon, make a new empty branch or project. Add its endpoint name (`ep-…`) to `TEST_ENDPOINTS`.
2. Put its two addresses in `DATABASE_URL` and `DATABASE_URL_UNPOOLED` in your terminal, with
   `BACKUP_ENCRYPTION_KEY` and the `BACKUP_R2_*` settings.
3. Build the structure with the code from the day of the backup: all migrations in `drizzle/`, and the
   `manual_*.sql` files by hand.
4. Look first: `npx tsx scripts/restore-backup.ts`. It shows the rows per table and changes nothing.
5. Put it back: `npx tsx scripts/restore-backup.ts --execute`. It goes through completely or not at all.
6. **Required (privacy law):** erase again whoever was erased after the backup. The file does not know
   them, so first copy the newer rows of `privacy_requests` and then those of
   `privacy_erasure_tombstones` from the live database, if it can still be read. Put production's
   `RATE_LIMIT_HASH_SECRET` in your terminal. Then run `npx tsx scripts/replay-erasure-tombstones.ts`,
   look at the counts, and run it again with `--execute`, before anybody can sign up
   (`docs/privacy/backup-erasure-policy.md`).
7. After an exercise: delete the branch and take its name off the list. In a real emergency: point the app
   and this service to the new database, and take its name off the list.
