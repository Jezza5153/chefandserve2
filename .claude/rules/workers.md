---
paths:
  - "workers/**"
  - "src/app/api/cron/**"
  - "src/app/api/webhooks/**"
---

# Workers, cron routes & webhooks — working rules

## Architecture (one supervisor, two kinds of job)

- Railway runs ONE process: `workers/supervisor.ts` starts every job in `JOBS` on its schedule (node-cron, Europe/Amsterdam). `workers/_run.ts` runs the job and writes down the outcome.
- A job is a **script** or a **route**:
  - `script`: a file in `workers/`, for work that only needs the database and mail. Runs as its own `tsx` subprocess. Exit code 0 = ok, anything else = failed.
  - `route`: `src/app/api/cron/<name>/route.ts`, for work that needs `src/`. The `workers/` folder is deployed on its own and CANNOT import the `@/` alias. The supervisor calls the route itself (GET); do not write a file in `workers/` for it.
- Cron routes auth with `Authorization: Bearer <CRON_SECRET>` compared via `timingSafeEqual`; no secret configured → 503.
- A route answers JSON: `ok: true`, or `ok: false` / an error status when it failed. `skipped: "<reason>"` = did nothing; a reason that starts with `already` counts as ok.
- Webhook routes (e.g. `resend-inbound`) verify svix HMAC signatures BEFORE processing, land the raw payload in `webhooks_received` (with `signatureValid`), and return 200 on per-item processing errors so one bad payload can't wedge provider retries.

## Conventions for a new job

- Add it to `JOBS` in `supervisor.ts`: `name` and `schedule` first and on one line (`scripts/gen-docs-state.ts` reads them), a Dutch `label` for the health page, and `script` or `route`.
- Dark-launch: `flag: "<NAME>_ENABLED"` (runs only on `"true"`). A route checks the same flag itself, so set it on Railway AND Vercel. Other switches: `offSwitch` (`"false"` stops it) and `setting` (the owner's switch in `business_settings`). Keys it cannot work without go in `needs`.
- Idempotent: a re-fire must be harmless (dedup ledger, per-user recency throttle, or a `lastSentDate` guard).
- Never swallow a failure: exit 1 or answer `ok: false`, or the health page says it works.
- Notifications from jobs go through `createNotification()` (best-effort, never throw into the job).

## How a failure is recorded

- Every run ends as `ok`, `skipped` or `failed`, with the reason, in `business_settings` under `job:<name>`, and shows on `/admin/system/health`.
- Only the first failure in a row goes to `error_log`.
- A missing key is `failed` when the job has a flag, a setting or a route; otherwise `skipped`.
- With `HEALTH_ALERTS_ENABLED` on Vercel, `/api/cron/health-check` mails the super_admin when a job is late or broken.

## Verify & run

```bash
cd workers && npx tsc --noEmit                      # workers have their own tsconfig — always run on worker changes
cd workers && npx tsx supervisor.ts --run-now=<name>  # one job, records the outcome, exits 1 on failure
```

This uses the database in your settings; on Railway that is production. Railway needs `CRON_SECRET` + `NEXT_PUBLIC_APP_URL`
(+ the job's own flag) in its env. More, including the backup: `workers/README.md`.
