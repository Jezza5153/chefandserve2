# Backup & erasure policy — chefandserve2.0

> How backups interact with the right to erasure (AVG art. 17).
> Pairs with the nightly job (`workers/backup.ts`), `scripts/restore-backup.ts`,
> `scripts/replay-erasure-tombstones.ts`, the `privacy_erasure_tombstones` table, and the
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
# 2. Copy the newer rows of privacy_requests and privacy_erasure_tombstones from the live
#    database: a backup does not know who was erased after it was made
# 3. Erase them again:
npx tsx scripts/replay-erasure-tombstones.ts           # count only, changes nothing
npx tsx scripts/replay-erasure-tombstones.ts --execute # erase
```

The restore script writes only to a database on the list of test databases, never to
production. All steps, including the preparation, are in `workers/README.md` under "Restoring".

`replay-erasure-tombstones.ts` finds everybody in `privacy_erasure_tombstones` who is in the
database again, and erases them with the same function and the same list of tables as the
erasure itself (`erasePersonRows` in `src/lib/domain/privacy-erasure.ts`, and
`src/lib/domain/privacy-register.ts`). So the same goes and the same stays: hours, payroll and
invoices are kept. It prints numbers per table, never a name, and it can run again: whoever is
gone is not counted a second time.

Know before you run it:

- **It needs `RATE_LIMIT_HASH_SECRET` of production.** Set it in the terminal, because `.env.local`
  normally holds another one. With the wrong one it recognises nobody by mail address, and somebody
  who only filled in a form stays behind. It checks this with the addresses on the requests and
  says so when none fits. Without the requests it cannot check it.
- **Copy the requests before the tombstones**, because a tombstone points to its request. When a
  request cannot be copied, leave `privacy_request_id` empty; the same for `erased_by` when that
  account is not in the backup. The request also holds the name and the phone number, and those
  are needed to take the person out of notes and messages.
- **Run it before anybody can sign up on the restored database.** Who is back and also signed up
  again is erased with the new sign-up included, because the two cannot be told apart. When only
  something newer is there, such as a new contact person of a client, it stays. The script counts
  both: look at those yourself before `--execute`.
- **Files are not in a backup.** They were deleted from storage at the erasure itself. When some
  could not be deleted, the request is still open: finish it on the screen of that request.

Because tombstones store an **HMAC of the email** (never the email itself) plus
the original ids, the replay works without reintroducing any PII of its own.

## Re-import / re-submission guard

If an erased person applies again as a chef with the same email, through the form on the site, or
sends a Jotform (chef or client), `findTombstoneByEmail()` recognises them. The application gets a
note that this person was erased before, and who is set for `privacy_request` gets a mail, so
somebody asks first before a new profile is made.

The request form for clients, the contact form and a request from the client portal do **not** look
for this yet.

## Checklist (restore runbook)

- [ ] Run `restore-backup.ts` without `--execute`; look at the rows per table.
- [ ] Run `restore-backup.ts --execute` on the target DB.
- [ ] Copy the newer rows of `privacy_requests`, then those of `privacy_erasure_tombstones`, from the
      live database.
- [ ] Run `replay-erasure-tombstones.ts` with production's `RATE_LIMIT_HASH_SECRET`; look at the counts.
- [ ] Run it with `--execute`, and once more without: "Er is niets te doen".
- [ ] Confirm no `users.email` lacks the `deleted-…@erased.invalid` form for any
      tombstoned id.
- [ ] Look up the tombstoned chefs and clients: address, date of birth, BSN, IBAN and ID number
      must be empty too.
- [ ] Only then route production traffic to the restored DB.
