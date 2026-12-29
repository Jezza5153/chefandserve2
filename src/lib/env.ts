/**
 * Environment-variable validation (zod).
 *
 * Why: missing config = subtle production failures. We want loud crashes at
 * build/start time instead of mysterious 500s at request time.
 *
 * Two schemas:
 *   - serverEnv: secrets, never exposed to the browser.
 *   - clientEnv: `NEXT_PUBLIC_*` keys safe to ship to the browser.
 *
 * Usage:
 *   import { env } from "@/lib/env";
 *   const url = env.NEXT_PUBLIC_APP_URL;       // works on client + server
 *   const dsn = env.DATABASE_URL;              // server only — never read in a "use client" file
 *
 * Safety: server keys parsed via `serverSchema.parse(process.env)` at module
 * load. Next.js's webpack tree-shakes `serverEnv.*` references out of the
 * client bundle. Importing this file in a client component is fine — only
 * the client keys leak into the client chunk.
 */

import { z } from "zod";

import { officePhone, realPhone } from "./site";

/* ----------------------------- schemas ---------------------------------- */

/**
 * For a setting the site can do without: a wrong value counts as not set, with a line in the log.
 * The code that reads it falls back to the safe side (no mail, no reminder, the published number).
 */
function forgiving<T extends z.ZodTypeAny>(schema: T) {
  return schema.optional().catch(({ error }) => {
    const [issue] = error.issues;
    console.warn(`[chef-and-serve] Setting ignored. ${issue?.path.join(".")}: ${issue?.message}`);
    return undefined;
  });
}
const onOff = () => forgiving(z.enum(["", "true", "false"]));

/** The areas in which the assistant can be allowed to act, for AI_ACTS. */
export const AI_AREAS = ["planning", "hours", "money", "chefs", "clients", "office"] as const;

/** Names of APP_ENV for a site where no mail may reach people. */
export const TEST_ENVIRONMENTS = ["staging", "development", "test"] as const;

const serverSchema = z.object({
  // Auth.js v5
  AUTH_SECRET: z
    .string()
    .min(32, "AUTH_SECRET must be at least 32 chars (generate via openssl rand -base64 32)"),
  AUTH_URL: z.string().url(),

  // Neon Postgres — pooled for runtime queries, unpooled for migrations
  DATABASE_URL: z
    .string()
    .url()
    .refine((v) => v.startsWith("postgres"), {
      message: "DATABASE_URL must be a Postgres connection string",
    }),
  DATABASE_URL_UNPOOLED: z
    .string()
    .url()
    .refine((v) => v.startsWith("postgres"), {
      message: "DATABASE_URL_UNPOOLED must be a Postgres connection string",
    }),

  // Resend — outbound transactional email
  RESEND_API_KEY: z
    .string()
    .startsWith("re_", "RESEND_API_KEY should start with 're_'"),
  RESEND_FROM_EMAIL: z.string().email(),
  // Where mail goes, see src/lib/mailer.ts. Only in production does it reach people. APP_ENV wins
  // over VERCEL_ENV and is needed where Vercel does not say it (Railway, a second project).
  APP_ENV: forgiving(
    z.string().trim().toLowerCase().pipe(
      z.enum(["", "production", ...TEST_ENVIRONMENTS], {
        errorMap: () => ({
          message: "is not a name we know, so all mail is held back. Use production, staging, development or test.",
        }),
      }),
    ),
  ),
  // Outside production every mail goes here. Empty: no mail leaves.
  MAIL_REDIRECT_TO: forgiving(z.string().trim().pipe(z.literal("").or(z.string().email()))),

  // Seed users (Phase 0). Placeholders for the office until real emails set.
  JEZZA_EMAIL: z.string().email(),
  MAARTEN_EMAIL: z.string().email(),
  GINA_EMAIL: z.string().email(),

  // Cloudflare R2 — file uploads. Optional until R2 is wired up.
  R2_ACCESS_KEY_ID: z.string().optional(),
  R2_SECRET_ACCESS_KEY: z.string().optional(),
  R2_BUCKET: z.string().optional(),
  R2_ENDPOINT: z.string().url().optional(),
  R2_PUBLIC_URL: z.string().url().optional(),

  // The assistant. Everything is optional until it is switched on. A wrong model, supplier or
  // budget stops the assistant and not the site: `assistantSetupProblem()` in lib/ai/config.ts.
  //   AI_ENABLED          — master switch.
  //   AI_AUDIENCE         — who gets the assistant, for example "owner,planner,chef,client".
  //                         Not set: only the owner.
  //   AI_ACTS             — in which areas it may act, for example "office,planning". Not set: in none.
  //                         A word that is no area stops the start, so nobody thinks something is on.
  //   AI_PROVIDER         — openai (when not set), anthropic, or fake (a set answer, not in production).
  //   AI_DAILY_BUDGET_USD — what one day may cost, in dollars. Not set: AI_DAILY_BUDGET, else 10.
  //   AI_CONFIRM_SECRET   — signs the approval of an action.
  //   OPENAI_MODEL / OPENAI_PORTAL_MODEL / OPENAI_FALLBACK_MODEL — office chat, portal chat, and the
  //                         model for a step the first one could not do.
  //   AI_MODEL_OWNER / AI_MODEL_LIGHT / AI_FALLBACK_MODEL — the same for anthropic.
  // Every model must stand in the price table (lib/ai/prices.ts).
  OPENAI_API_KEY: z
    .string()
    .startsWith("sk-")
    .refine((key) => !key.startsWith("sk-ant-"), "is a Claude key. Put it in ANTHROPIC_API_KEY")
    .optional(),
  ANTHROPIC_API_KEY: z.string().startsWith("sk-ant-").optional(),
  AI_ENABLED: z.enum(["true", "false"]).optional(),
  AI_CONFIRM_SECRET: z
    .string()
    .min(32, "AI_CONFIRM_SECRET must be ≥32 chars (openssl rand -base64 32)")
    .optional(),
  OPENAI_MODEL: z.string().optional(),
  OPENAI_PORTAL_MODEL: z.string().optional(),
  OPENAI_FALLBACK_MODEL: z.string().optional(),
  AI_AUDIENCE: z.string().optional(),
  AI_ACTS: z
    .string()
    .superRefine((list, ctx) => {
      const areas: readonly string[] = AI_AREAS;
      for (const word of list.split(",").map((w) => w.trim())) {
        if (word && !areas.includes(word)) {
          ctx.addIssue({ code: "custom", message: `"${word}" is not an area. Choose from ${areas.join(", ")}, with commas in between` });
        }
      }
    })
    .optional(),
  AI_PROVIDER: z.string().optional(),
  AI_MODEL_OWNER: z.string().optional(),
  AI_MODEL_LIGHT: z.string().optional(),
  AI_FALLBACK_MODEL: z.string().optional(),
  AI_DAILY_BUDGET_USD: z.string().optional(),
  AI_DAILY_BUDGET: z.coerce.number().positive().optional().catch(undefined),
  // What the assistant does by itself at night: signals for the owner, things to remember from chats,
  // concepts for the coming week.
  AI_WATCHDOG_ENABLED: onOff(),
  AI_MEMORY_MINING_ENABLED: onOff(),
  AI_PREPLAN_ENABLED: onOff(),
  // Reads a pasted message or a mail into fields. A person checks them and does the rest.
  AI_READER_ENABLED: onOff(),
  // The list "Klaar voor jou": work that waits, each with the button that does it. Without a model.
  AI_PREPARED_ENABLED: onOff(),
  // Claude looks up the tools it seldom needs instead of getting all of them with every question.
  AI_TOOL_SEARCH_ENABLED: onOff(),
  //   CRON_SECRET — bearer secret Vercel Cron sends as `Authorization: Bearer <secret>`.
  //   Gates /api/cron/* (the nightly jobs). Missing → the cron routes
  //   refuse to run (so they can't be triggered publicly).
  CRON_SECRET: z.string().min(16, "CRON_SECRET must be ≥16 chars").optional(),

  // sent.dm — WhatsApp/SMS SEND provider (messaging/notifications, NOT an AI channel).
  //   SENT_DM_API_KEY  — secret, sent as the `x-api-key` header. Missing → sendWhatsApp() no-ops.
  //   SENT_DM_BASE_URL — override the API base (default https://api.sent.dm).
  // NB: sending requires a pre-approved WhatsApp template (Meta rule); we send template+params.
  SENT_DM_API_KEY: z.string().optional(),
  SENT_DM_BASE_URL: z.string().url().optional(),

  // Phase 1 PR-S1A — rate-limit key derivation secret.
  // hmac_sha256(SECRET, scope+":"+identifier) becomes the row primary key.
  // Optional during the deploy window where the env var hasn't been set yet;
  // src/lib/rate-limit.ts throws clearly if it's missing AT CALL TIME.
  RATE_LIMIT_HASH_SECRET: z
    .string()
    .min(32, "RATE_LIMIT_HASH_SECRET must be ≥32 chars (openssl rand -base64 32)")
    .optional(),

  // Phase 1 PR-S1B — Cloudflare Turnstile (anti-bot challenge on /login).
  // BOTH must be set together for Turnstile verification to activate.
  // Missing → graceful degradation: login still works, rate-limit only.
  // TURNSTILE_BYPASS=1 is preview-only escape hatch — rejected in production.
  TURNSTILE_SECRET: z.string().optional(),
  TURNSTILE_BYPASS: z.string().optional(),

  // Phase 1 PR-S2A — TOTP secret-encryption key.
  // 32-byte base64. Decrypts users.totp_secret_encrypted via AES-256-GCM.
  // Optional during the deploy window; src/lib/totp.ts throws at call time
  // if 2FA features are used without it being set.
  TOTP_ENCRYPTION_KEY: z
    .string()
    .min(32, "TOTP_ENCRYPTION_KEY must be ≥32 chars (openssl rand -base64 32)")
    .optional(),

  // PR-FB-0 — onboarding/payroll PII secret-encryption key.
  // 32-byte base64. Encrypts special-category PII at rest (chefs.bsn_encrypted /
  // iban_encrypted / id_number_encrypted) via AES-256-GCM (src/lib/crypto.ts).
  // Separate from TOTP_ENCRYPTION_KEY so the two keys rotate independently.
  // Optional during the deploy window; src/lib/crypto.ts throws at call time if a
  // PII field is encrypted/decrypted without it being set.
  PII_ENCRYPTION_KEY: z
    .string()
    .min(32, "PII_ENCRYPTION_KEY must be ≥32 chars (openssl rand -base64 32)")
    .optional(),

  // Phase 1 PR-S2B — challenge gate switch.
  //   false (default) → challenge code ships but is INACTIVE.
  //   true            → internal users with totp_enabled=true MUST clear
  //                     /verify-2fa before reaching /admin/*.
  // Documented runbook: SQL escape hatch via Neon dashboard if a super_admin
  // locks themselves out. See plan PR-S2C.
  TOTP_ENFORCE: z.enum(["true", "false"]).default("false"),
  /** Hours before a 2FA verification expires and the user must re-verify. */
  TOTP_REVERIFY_HOURS: z.coerce.number().int().positive().default(12),

  // PR-REM-1 — reminders worker dark-launch flag (the Railway worker reads this).
  // Default off; flip to 'true' once the owner's first rule is verified.
  REMINDERS_ENABLED: z.enum(["true", "false"]).optional(),

  // KPI-5 — forecast/projection panel dark-launch flag. Default off; the insights
  // page stays correct when unset (forecastEnabled() gates only the projection block).
  KPI_FORECAST_ENABLED: z.enum(["true", "false"]).optional(),

  // CV-AI-1 — AI reads a chef's CV → proposes profile fields for owner review.
  // Default off; chefs.enrich_from_cv tool + nightly sweep no-op until set.
  CV_AI_PROFILING_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-14 — Web Push. All optional → the feature stays dark until the owner
  // generates a VAPID keypair (`npx web-push generate-vapid-keys`) + flips the flag.
  // VAPID_PUBLIC_KEY must equal NEXT_PUBLIC_VAPID_PUBLIC_KEY (client uses the latter).
  WEB_PUSH_ENABLED: z.enum(["true", "false"]).optional(),
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),

  // CHEF-15 — WhatsApp delivery for chef notifications (via sent.dm). Default off;
  // needs SENT_DM_API_KEY + Meta-approved templates. The high-urgency safety net.
  CHEF_WHATSAPP_ENABLED: z.enum(["true", "false"]).optional(),

  // BOARD-1 — communal board ("Prikbord"). Gates the chef-facing feed + the
  // new-post fan-out. Owner authoring is RBAC-gated regardless; default off so
  // chefs see nothing + no mass notification fires until the owner opts in.
  BOARD_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-OPEN — chefs browse open shifts + raise their hand ("vraag een dienst aan").
  // Default off; express-interest only (planner still curates the placement).
  CHEF_OPEN_SHIFTS_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-PR2 — first-qualified-wins for EMERGENCY shifts only. When on, a chef can
  // instantly claim a shift flagged is_emergency (confirmed). Default off; normal
  // shifts stay planner-curated interest-only.
  EMERGENCY_CLAIM_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-PR2 — offer lifecycle: hours a proposal stays open before it counts as
  // "verlopen" (derived). Default 24; numeric string.
  OFFER_EXPIRY_HOURS: z.string().optional(),

  // CHEF-PR2 — offer-expiry sweep: when on, the cron alerts the owner about
  // proposals that lapsed un-responded (notify-only, no status change). Default off.
  OFFER_EXPIRY_SWEEP_ENABLED: z.enum(["true", "false"]).optional(),
  // Automatic reminders (lib/domain/reminder-run.ts): with only <job>_ENABLED a run is a trial that
  // sends nothing. With <job>_SEND as well it sends.
  OFFER_EXPIRY_SWEEP_SEND: onOff(),
  SHIFT_REMINDERS_SEND: onOff(),
  INVOICE_REMINDERS_ENABLED: onOff(),
  INVOICE_REMINDERS_SEND: onOff(),
  // For somebody at the office, about their own list and what stands on their name in the agenda.
  OFFICE_REMINDERS_ENABLED: onOff(),
  OFFICE_REMINDERS_SEND: onOff(),

  // Looks every night whether hours, rates and invoices add up, and tells the office what does not.
  NIGHTLY_CHECKS_ENABLED: onOff(),

  // Mail and a bell to the super admin when a job, the mail or the backup stops. The backup itself
  // runs on Railway: its BACKUP_* settings are only there (workers/README.md).
  HEALTH_ALERTS_ENABLED: onOff(),

  // Terms, work on loan and costs, as the client reads them.
  CLIENT_TERMS_ENABLED: onOff(),
  WAADI_NOTICE_ENABLED: onOff(),
  CLIENT_CANCEL_FEE_ENABLED: onOff(),
  // The client portal: its menu with "Uren tekenen", and what it shows of an invoice.
  CLIENT_PORTAL_NEW_ENABLED: onOff(),
  CLIENT_INVOICE_DETAILS_ENABLED: onOff(),
  // Buttons for chefs and clients with a fixed question and an answer from their own data. Works
  // without the assistant.
  PORTAL_QUESTIONS_ENABLED: onOff(),
  // News about a shift or about corrected hours.
  SHIFT_NEWS_CHEF_ENABLED: onOff(),
  SHIFT_NEWS_CLIENT_ENABLED: onOff(),
  HOURS_CORRECTION_NOTICE_ENABLED: onOff(),
  // Working hours and rest that the law does not allow stop a plan. Off: the planner gets a warning.
  WORKING_TIME_HARDGATE_ENABLED: onOff(),
  // Only a copy of an ID that the office checked counts.
  DOCUMENT_REVIEW_REQUIRED: onOff(),
  // Tells a chef that a document is refused or runs out. Also read by the worker document-expiry.
  DOCUMENT_CHEF_MESSAGES_ENABLED: onOff(),
  // The office invites several chefs to the portal in one go.
  BULK_INVITE_ENABLED: onOff(),

  // The key a delivery of the old Jotform forms must carry. Empty: those routes are closed.
  JOTFORM_WEBHOOK_SECRET: forgiving(
    z.string().trim().pipe(
      z.literal("").or(z.string().min(24, "must be at least 24 characters, so the old forms stay closed")),
    ),
  ),

  // CHEF-PR5 — when on, matching SOFT-scores the chef's own travel-radius + avoid
  // preferences (captured in PR-1). Default off → live planner ranking unchanged.
  MATCHING_PREFS_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-PR6 — when on, matching SOFT-scores behaviour reliability (acceptance rate +
  // cancellations from chef_events). Default off → live planner ranking unchanged.
  // Raw numbers stay INTERNAL (AVG): only warm reasons + internal warnings surface.
  MATCHING_RELIABILITY_ENABLED: z.enum(["true", "false"]).optional(),

  // P3b — when on, findMatchesForShift orders the klant's FAVORITE chefs up and
  // BLOCKED chefs down (sink-visible, never excluded — the planner can still override/
  // un-block), so the dashboard fill-drawer + planner + autofill respect the same
  // favorite/blocked the shift-detail page already does. Default off → ranking unchanged.
  MATCHING_FAVORITES_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-PR5 — when on, matching SOFT-boosts chefs whose curated skill tags overlap
  // the client's requirement tags. Default off → live planner ranking unchanged.
  MATCHING_TAGS_ENABLED: z.enum(["true", "false"]).optional(),

  // P3c — when on, the dashboard "Vul deze dienst" drawer surfaces per-candidate marge
  // (revenue − loon − reis, reusing estimateMargin) so the owner sees the financial
  // signal — negative marge shows a red guard chip — at the one-click propose moment.
  // Default off → drawer unchanged + zero extra compute. (The richer assign-time actions
  // — assign-anyway+reason / ask-client-approval — are P3c-2.)
  MATCHING_MARGIN_GUARD_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-PR2 (R2#13) — replacement handover. When on, cancelling a chef who was
  // already accepted/confirmed tells them "ga niet naar de locatie" + stops their
  // Arrival Trust monitoring. Default off (dark-launch; idempotent per placement).
  REPLACEMENT_HANDOVER_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-PR3 — in-shift status signals (onderweg/vertraagd/hulp/onveilig/kan-niet-
  // starten). When on, the one-tap buttons on the chef shift screen record a signal
  // + notify the owner (safety = urgent push). Default off (dark-launch).
  SHIFT_SIGNALS_ENABLED: z.enum(["true", "false"]).optional(),

  // P4a — Emergency mode foundation. When on, on-page detection (P4b) opens escalations
  // + shows the dashboard red banner. The read-model + idempotent CRUD ship dark behind
  // this (no caller yet); the chef_signal trigger is additionally gated on
  // SHIFT_SIGNALS_ENABLED. Default off.
  EMERGENCY_MODE_ENABLED: z.enum(["true", "false"]).optional(),

  // P5a-2 — render the assistant's shifts.suggest_chefs shortlist as action rows with a
  // "Stel voor" button (→ /api/ai/shortlist/propose, the same audited proposePlacement the
  // fill-drawer uses). Off → the chat stays text-only, behaviour unchanged. Default off.
  AI_SHORTLIST_ACTIONS_ENABLED: z.enum(["true", "false"]).optional(),
  /** RATING-LOOP: <=3-star klant rating auto-creates an owner follow-up on the agenda. */
  RATING_FOLLOWUP_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-PR4 — shift-relative reminders (~24h/2h/15min before a confirmed shift).
  // When on, a 15-min ticker POSTs /api/cron/shift-reminders, which reminds the chef
  // (in-app always; push for 2h+start), once per tier. Default off (dark-launch).
  SHIFT_REMINDERS_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-PR4 — "niet storen" during an active shift. When on, a non-urgent offer
  // skips push/WhatsApp while the chef is mid-shift (the in-app bell still lands).
  // Default off → notifications behave as before.
  DND_DURING_SHIFT_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-PR4 — clock-out recovery. When on, the complete-placements worker prompts
  // the chef in-app to submit their hours the moment the draft (provisional) row is
  // created — instead of only the +24h hours-reminders nudge. Default off (worker
  // reads process.env directly; this entry documents + validates it).
  CLOCK_OUT_RECOVERY_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-PR3 — Aankomstzekerheid (Arrival Trust). When on, the PWA does an on-device
  // 1km arrival check in the 20 min before a shift (sends only the result, never
  // coordinates). Default off — go-live needs an AVG/DPIA sign-off.
  ARRIVAL_TRUST_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-PR8 — Money Explainer (/chef/money). Bruto/netto/ZZP INDICATIE calculator.
  // Default off — owner must verify the assumption table against current official
  // tables (Belastingdienst loontabellen etc.) before flipping.
  MONEY_EXPLAINER_ENABLED: z.enum(["true", "false"]).optional(),

  // P3a — compliance HARD-GATE. When on, proposePlacement refuses a chef whose
  // deployability verdict is 'blocked' (archived/inactive · ID verlopen · missing
  // payroll/identity essentials) unless a human overrides WITH a reason (audited as
  // placements.compliance_override). AI can never override. Default off → live
  // proposal behaviour unchanged until the owner is ready to enforce it.
  COMPLIANCE_HARDGATE_ENABLED: z.enum(["true", "false"]).optional(),
  /** Klant-blacklist hard-gate: a chef in clients.blockedChefIds can't be proposed/
   *  published at that klant without a human override-with-reason. */
  KLANT_BLACKLIST_GATE_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-PR4b — owner clock-out digest. When on, a daily ticker POSTs
  // /api/cron/clockout-digest, which surfaces planned-vs-actual overruns + the
  // PR-4a review flags as ONE owner notification (notify-only, owner-only,
  // one per day). Default off; the endpoint re-checks the flag.
  CLOCKOUT_DIGEST_ENABLED: z.enum(["true", "false"]).optional(),

  // CHEF-PR11 — NL/EN language toggle for the chef portal. When on, chefs see a
  // language switch and an "en" cookie is honoured; when off, everything stays
  // Dutch (the dictionary default), so prod is unchanged until the EN copy is
  // complete. Per-device via a cookie — no DB column, no shared-table edit.
  I18N_ENABLED: z.enum(["true", "false"]).optional(),

  // Vercel injects this automatically; defaulted for local dev
  VERCEL_ENV: z.enum(["development", "preview", "production"]).default("development"),
});

const clientSchema = z.object({
  NEXT_PUBLIC_SITE_URL: z.string().url(),
  NEXT_PUBLIC_APP_URL: z.string().url(),
  /** Optional — when present, the login page renders the Turnstile widget. */
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: z.string().optional(),
  /** CHEF-14 — VAPID public key for Web Push subscribe (safe to expose). */
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: z.string().optional(),
  /** The number chefs call. Leave it out to use the published office number (`site.phone`). */
  NEXT_PUBLIC_MAARTEN_PHONE: forgiving(
    z.string().refine((v) => !v || realPhone(v) !== null, {
      message: "is an example number or not a phone number. Set the real one, or leave it out",
    }),
  ),
});

/* ----------------------------- parse ------------------------------------ */

/**
 * The client-safe slice is collected explicitly: only keys listed here are
 * exposed via `env.*` to client components. This prevents accidental leaks.
 */
const processClientEnv = {
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
  NEXT_PUBLIC_MAARTEN_PHONE: process.env.NEXT_PUBLIC_MAARTEN_PHONE,
};

/* ----------------------------- runtime parse logic ---------------------- */

const isServer = typeof window === "undefined";

type ServerEnv = z.infer<typeof serverSchema>;
type ClientEnv = z.infer<typeof clientSchema>;

function parseEnv(): ServerEnv & ClientEnv {
  if (isServer) {
    const serverResult = serverSchema.safeParse(process.env);
    const clientResult = clientSchema.safeParse(processClientEnv);

    if (!serverResult.success || !clientResult.success) {
      const issues: string[] = [];
      if (!serverResult.success) {
        issues.push(
          "Server env errors:\n" +
            serverResult.error.issues
              .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
              .join("\n"),
        );
      }
      if (!clientResult.success) {
        issues.push(
          "Client env errors:\n" +
            clientResult.error.issues
              .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
              .join("\n"),
        );
      }
      throw new Error(
        `\n[chef-and-serve] Invalid environment variables.\n${issues.join("\n")}\n\n` +
          `Tip: copy .env.example to .env.local and fill in the missing values, ` +
          `or set them in Vercel project Settings → Environment Variables.\n`,
      );
    }
    if (!officePhone()) {
      console.warn(
        "[chef-and-serve] No phone number of the office is known, so every mail leaves without one. " +
          "Set NEXT_PUBLIC_MAARTEN_PHONE, or correct `phone` in src/lib/site.ts.",
      );
    }
    return { ...serverResult.data, ...clientResult.data };
  }

  // Client-side: server keys aren't available; return only the client slice
  // cast to the wider type. Reading any server key on the client would be a
  // logical bug (the value is undefined at runtime in the browser anyway).
  const clientResult = clientSchema.safeParse(processClientEnv);
  if (!clientResult.success) {
    throw new Error(
      `[chef-and-serve] Missing public env: ${clientResult.error.issues
        .map((i) => i.path.join("."))
        .join(", ")}`,
    );
  }
  // Cast: client code that reads a server key is broken regardless; the value
  // would be undefined at runtime. The cast keeps server-side call sites typed.
  return clientResult.data as ServerEnv & ClientEnv;
}

/**
 * Validated environment access. Use `env.X` everywhere instead of
 * `process.env.X` so missing keys are caught at startup, not request time.
 */
export const env = parseEnv();

/** Convenience flag — true when running under Vercel's production env. */
export const isProduction = process.env.VERCEL_ENV === "production";
