# Backup & erasure policy — chefandserve2.0

> How backups interact with the right to erasure (AVG art. 17).
> Pairs with the nightly job (`workers/backup.ts`), `scripts/restore-backup.ts`,
> `scripts/replay-erasure-tombstones.mjs`, the `privacy_erasure_tombstones` table, and the
> retention worker (`workers/retention.ts`).

## The problem

A backup taken **before** an erasure still contains the erased person's PII. If
that backup is later restored, the PII **resurrects** — re-creating data we were
legally obliged to delete. AVG accepts that you cannot scrub historical backups
in place, *provided* backups are:

1. **isolated** (not used for normal processing / access / export), and
2. **re-erased on restore**, before the restored data serves production.

## Backup properties

- **Made every night** by the job `backup` on Railway, when `BACKUP_ENABLED` is on. Each run
  is recorded in `backup_runs`, with a checksum.
- **Encrypted** — AES-256-GCM, before the file leaves the job. The key
  (`BACKUP_ENCRYPTION_KEY`) is kept apart from the files.
- **Isolated** — the files are in a bucket of their own, with a key of its own, apart from the
  documents of chefs and clients.
- **Retention** — 30 days. The job then deletes the file itself.
- **Optional extra copy on a Mac** (`scripts/backup-neon.sh`) — the same rules apply to it. Set
  `AGE_PUBLIC_KEY`, so that the file is encrypted too. The script deletes copies after 12
  weeks.
- **Not a data source** — backups are **never** used to answer a data-subject
  access/export request or for any normal processing. They exist solely for
  disaster recovery.

## The hard rule: replay tombstones before production use

When a backup is restored to **any** environment that could serve real data
(production, a promoted Neon branch, a staging DB exposed to staff), the restore
runbook MUST, before traffic is allowed:

```bash
# 1. Restore the encrypted backup into an empty test database
npx tsx scripts/restore-backup.ts                      # compare only, changes nothing
npx tsx scripts/restore-backup.ts --execute            # put the data back
# 2. Copy the newer rows of privacy_erasure_tombstones from the live database: a backup does
#    not know who was erased after it was made
# 3. Re-apply every erasure:
node scripts/replay-erasure-tombstones.mjs --dry-run   # inspect what will be re-erased
node scripts/replay-erasure-tombstones.mjs             # apply
```

The restore script writes only to a database on the list of test databases, never to
production. All steps, including the preparation, are in `workers/README.md` under "Restoring".

`replay-erasure-tombstones.mjs` reads every row in `privacy_erasure_tombstones`
and re-anonymises the matching `users` / `chefs` / `clients` identity rows by
their original id. It is **idempotent** — if the restored DB already reflects the
erasure, it does nothing. It does **not** touch legal-held financial rows
(`shift_hours`, payroll), which were retained by design.

**What the script does not do yet:** erasure itself covers every table (`src/lib/domain/privacy-register.ts`). The
replay only handles the three above. Messages, notes, applications, mails and documents of somebody who was erased
after the backup was made come back with a restore. Do not use a restored database for real work before those
people have been erased from it completely; the tombstones hold their ids.

Because tombstones store an **HMAC of the email** (never the email itself) plus
the original ids, the replay works without reintroducing any PII of its own.

## Re-import / re-submission guard

If an erased person applies again with the same email, through the form on the site or through
Jotform, a lookup on `findTombstoneByEmail()` flags that this subject was previously erased so a human
reconfirms intent before the record is re-created — preventing silent
re-importing of just-erased data.

## Checklist (restore runbook)

- [ ] Run `restore-backup.ts` without `--execute`; look at the rows per table.
- [ ] Run `restore-backup.ts --execute` on the target DB.
- [ ] Copy the newer rows of `privacy_erasure_tombstones` from the live database.
- [ ] Run `replay-erasure-tombstones.mjs --dry-run`; sanity-check the counts.
- [ ] Run `replay-erasure-tombstones.mjs` (apply).
- [ ] Confirm no `users.email` lacks the `deleted-…@erased.invalid` form for any
      tombstoned id.
- [ ] Look up the tombstoned chefs and clients: address, date of birth, BSN, IBAN and ID number
      must be empty too.
- [ ] Only then route production traffic to the restored DB.
