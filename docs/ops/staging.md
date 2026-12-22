# A test site next to the real one

For trying changes with a real database, a real login and real mail, without touching a real chef or client. Nothing of this exists yet; a person sets it up once. Ordinary pull requests do not need it: `.github/workflows/checks.yml` builds and tests them with invented settings.

**Only made-up people.** Never copy production into it: a copy brings identity papers, bank accounts and mail addresses along.

## Set it up

1. **Database.** An empty Neon branch or project. Then:
   - `npm run db:migrate`
   - by hand, in this order: `drizzle/manual_pgvector_prep.sql`, `drizzle/manual_ai_embeddings.sql`, `drizzle/manual_legacy_ops_monthly.sql`. Without the last one the dashboard of the office breaks.
   - Every script refuses a database that is not on the list in `scripts/lib/databases.mjs`. Add the new one there first.
2. **Fill it:** `npm run db:seed`, `npm run db:seed:forms`, `node scripts/seed-retention-policies.mjs`, then the demo data if you want it. The seed makes three staff accounts from the three mail settings below.
3. **One fixed branch called `staging`** in GitHub. Note the address Vercel gives it. Links in mails are built from that address, so it must not change per build.
4. **The settings below** on Vercel, for Preview, limited to the branch `staging`. New secrets, never the values of production.
5. **Take the shared rows out of Preview.** `AI_CONFIRM_SECRET` and the model key stand in one row with Production today. Preview gets its own.
6. **Protection.** Switch on Vercel's deployment protection for previews, so nobody finds the test site by accident.
7. **Try it:** `scripts/smoke-prod.sh <staging address>`, then log in as owner, chef and client. The login mail has to arrive in the test mailbox.

## Settings

| Setting | Value |
|---|---|
| `APP_ENV` | `staging`. Then no mail reaches a real person |
| `MAIL_REDIRECT_TO` | One test mailbox. Every mail goes there. Empty: no mail leaves, so logging in with a link does not work |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | The staging database, pooled and direct |
| `AUTH_SECRET`, `RATE_LIMIT_HASH_SECRET`, `TOTP_ENCRYPTION_KEY` | New ones. Without the last two nobody can log in |
| `AUTH_URL`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SITE_URL` | The fixed address of the branch |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | A key of its own that can only send |
| `JEZZA_EMAIL`, `MAARTEN_EMAIL`, `GINA_EMAIL` | Three test addresses you can read |
| `AI_ENABLED`, `AI_AUDIENCE`, `AI_CONFIRM_SECRET` | `true`, who may use the assistant, and a secret of its own |
| `AI_PROVIDER` | `fake` gives prepared answers without a key. For real answers: the name of the supplier, with a key of its own and a small monthly limit |
| `PII_ENCRYPTION_KEY` | Only to try onboarding and bank accounts. New |
| `R2_*` | Only to try uploads. A second bucket with its own key. Without these the uploads are hidden |

Everything else is off or has a safe value when it is missing (`.env.example`).

## Background jobs

Leave them off. Vercel starts its scheduled jobs only on production. To try one, run it by hand in a terminal that holds the staging settings only: `npx tsx workers/supervisor.ts --run-now=<name>`. Set `NEXT_PUBLIC_APP_URL` there too.
