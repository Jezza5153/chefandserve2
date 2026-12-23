import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthError, CredentialsSignin } from "next-auth";
import { eq } from "drizzle-orm";

import { loginMessage } from "./messages";
import { PasswordLogin } from "./PasswordLogin";
import { CallOffice } from "@/components/CallOffice";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { ForgetKeptPages } from "@/components/chef/OfflineCopy";
import { auth, signIn } from "@/lib/auth";
import { checkLoginLimit } from "@/lib/auth-guard";
import { db } from "@/lib/db/client";
import { recordAuditFromRequest } from "@/lib/audit";
import { errorLog, users } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { defaultLandingFor } from "@/lib/permissions";
import { extractClientIp } from "@/lib/rate-limit";
import { safeNextPath } from "@/lib/safe-next";
import { buildCookieValue, TWOFA_COOKIE_NAME } from "@/lib/totp-cookie";
import { verifyTurnstileToken } from "@/lib/turnstile";

/**
 * Login page — dual flow.
 *
 * PR-S2E: a single form with three fields (email, password, 2FA code) +
 * two submit buttons:
 *
 *  - Primary "Inloggen" → password+TOTP path (Credentials provider).
 *    Internal staff after the wizard use this.
 *
 *  - Secondary "Stuur eenmalige inloglink" → magic-link path (Resend).
 *    Chefs/klanten use this. Internal users who haven't enrolled yet
 *    also use this — first login bounces to /admin/account/setup.
 *
 * Both run Turnstile (PR-S1B). Asking for a link has a rate limit here (PR-S1A);
 * wrong passwords and codes are counted in `authorize`, which can also be called
 * without this page. Both honor the seed-only rule via the signIn callback in auth.ts.
 */
export const metadata: Metadata = {
  title: "Inloggen",
  description: "Inloggen voor chefs, klanten en kantoor van Chef & Serve.",
};

/* -------- gates ------------------------------------------------------ */

async function turnstileGate(formData: FormData): Promise<void> {
  const ip = extractClientIp(await headers());

  // Turnstile (graceful no-op if env vars missing).
  const tsToken = String(formData.get("cf-turnstile-response") ?? "");
  const tsResult = await verifyTurnstileToken({
    token: tsToken,
    remoteIp: ip,
  });
  if (!tsResult.ok) {
    await db
      .insert(errorLog)
      .values({
        message: `Turnstile rejected: ${tsResult.codes.join(",")}`,
        severity: "warning",
        url: "/login",
        context: { codes: tsResult.codes, reason: tsResult.reason },
      })
      .catch(() => {});
    redirect("/login?error=turnstile");
  }
}

async function mailLimitGate(email: string): Promise<void> {
  const ip = extractClientIp(await headers());

  // Two-gate rate limit. Scopes never mix identifiers.
  const emailGate = await checkLoginLimit("magic_link_email", email);
  if (!emailGate.ok) {
    await recordAuditFromRequest({
      action: "auth.rate_limited",
      resource: "auth",
      after: {
        scope: "magic_link_email",
        retryAfterSec: emailGate.retryAfterSec,
      },
    })
      .catch(() => {});
    redirect(`/login?error=too-many&retry=${emailGate.retryAfterSec}`);
  }
  const ipGate = await checkLoginLimit("magic_link_ip", ip);
  if (!ipGate.ok) {
    await recordAuditFromRequest({
      action: "auth.rate_limited",
      resource: "auth",
      after: {
        scope: "magic_link_ip",
        retryAfterSec: ipGate.retryAfterSec,
      },
    })
      .catch(() => {});
    redirect(`/login?error=too-many&retry=${ipGate.retryAfterSec}`);
  }
}

/* -------- server actions -------------------------------------------- */

async function passwordLogin(formData: FormData) {
  "use server";
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const totp = String(formData.get("totp") ?? "").trim();

  if (!email || !email.includes("@")) {
    redirect("/login?error=invalid-email");
  }
  if (!password || !totp) {
    redirect("/login?error=password-missing-fields");
  }

  await turnstileGate(formData);

  try {
    await signIn("password-totp", {
      email,
      password,
      totp,
      redirect: false,
    });
    // signIn already verified password + TOTP (or a recovery code). Mint the
    // 2FA-verified cookie NOW so the middleware 2FA gate is satisfied — otherwise
    // the user gets bounced straight to /verify-2fa to re-enter the SAME code they
    // just typed. Bound to the user's enrolledAt (so an admin 2FA-reset still
    // invalidates it), exactly like the /verify-2fa page does.
    const [u] = await db
      .select({ id: users.id, totpEnrolledAt: users.totpEnrolledAt })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (u) {
      const enrolledAtMs = u.totpEnrolledAt
        ? new Date(u.totpEnrolledAt).getTime()
        : Date.now();
      const cookie = await buildCookieValue({ userId: u.id, enrolledAtMs });
      (await cookies()).set(TWOFA_COOKIE_NAME, cookie.value, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        maxAge: cookie.maxAge,
        path: "/",
      });
    }
    redirect("/admin");
  } catch (err) {
    // CredentialsSignin or other AuthError → generic error. Don't reveal
    // whether the password or the TOTP code was the failing factor.
    if (err instanceof CredentialsSignin && err.code.startsWith("wait-")) {
      redirect(`/login?error=paused&retry=${err.code.slice("wait-".length)}`);
    }
    if (err instanceof AuthError) {
      redirect("/login?error=bad-credentials");
    }
    throw err;
  }
}

async function sendMagicLink(formData: FormData) {
  "use server";
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  if (!email || !email.includes("@")) {
    redirect("/login?error=invalid-email");
  }

  await turnstileGate(formData);
  await mailLimitGate(email);

  try {
    await signIn("resend", {
      email,
      redirect: false,
    });
    redirect(`/verify?email=${encodeURIComponent(email)}`);
  } catch (err) {
    if (err instanceof AuthError) {
      // Same UI for known/unknown — no enumeration.
      redirect("/verify?email=" + encodeURIComponent(email));
    }
    throw err;
  }
}

/* -------- page -------------------------------------------------------- */

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; retry?: string; next?: string; reset?: string }>;
}) {
  const params = await searchParams;

  // Already signed in? Bypass.
  const session = await auth();
  if (session?.user) {
    redirect(safeNextPath(params.next, defaultLandingFor(session.user.roles ?? [])));
  }

  const errorMsg = loginMessage(params.error, params.retry);
  const linkExpired = params.error === "Verification";

  const resetBanner =
    params.reset === "password"
      ? "Wachtwoord opgeslagen. Log nu in met je nieuwe wachtwoord en je huidige 2FA-code."
      : params.reset === "2fa"
        ? "2FA is gereset. Log in via een eenmalige inloglink — daarna stel je opnieuw een authenticator in via de setup-wizard."
        : null;

  return (
    <div className="mx-auto w-full max-w-md rounded-lg border border-burgundy/15 bg-white p-6 sm:p-8 md:p-10">
      {/* A login can also run out by itself: then this page is the first one after it. */}
      <ForgetKeptPages />
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Inloggen
      </p>
      <h1 className="mt-3 font-serif text-3xl text-ink-900 md:text-4xl">
        Welkom terug
      </h1>
      <p className="mt-4 text-sm leading-relaxed text-ink-700">
        Vul je e-mailadres in en we sturen je een eenmalige inloglink.
        Geen wachtwoord nodig.
      </p>

      {resetBanner ? (
        <p className="mt-6 rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          ✓ {resetBanner}
        </p>
      ) : null}

      <form
        className="mt-8 space-y-4"
        aria-label="Inlogformulier"
      >
        <div>
          <label
            htmlFor="email"
            className="mb-2 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy"
          >
            E-mailadres
          </label>
          <input
            type="email"
            id="email"
            name="email"
            placeholder="jij@chefandserve.nl"
            required
            autoComplete="email"
            autoFocus
            className="w-full rounded border border-ink-200 bg-white px-4 py-3 text-ink-900 placeholder-ink-500 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
          />
        </div>

        {/* Password + TOTP — collapsed by default so first-time chef/klant
            visitors aren't intimidated. The submit button now lives WITH the
            fields (PasswordLogin), so clicking it can't submit an empty password.
            Auto-opens after a password-related error so the fields are visible. */}
        <PasswordLogin
          passwordAction={passwordLogin}
          defaultOpen={
            params.error === "bad-credentials" ||
            params.error === "paused" ||
            params.error === "password-missing-fields"
          }
        />

        {errorMsg && (
          <p
            role="alert"
            className="rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy"
          >
            {errorMsg}
          </p>
        )}

        <TurnstileWidget siteKey={env.NEXT_PUBLIC_TURNSTILE_SITE_KEY} />

        {/* Primary action: magic-link. Most logins use this (chef + klant
            always; internal staff before wizard; internal staff who don't
            want to type the password). The password+2FA submit lives inside
            PasswordLogin above, next to its fields. */}
        <button
          type="submit"
          formAction={sendMagicLink}
          className="min-h-11 w-full rounded-full bg-burgundy px-6 py-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white transition-colors hover:bg-burgundy-900"
        >
          {linkExpired ? "Stuur een nieuwe inloglink" : "Stuur eenmalige inloglink"}
        </button>
      </form>

      <div className="mt-6 flex flex-col gap-1 text-xs">
        <Link
          href="/login/forgot-password"
          className="text-burgundy underline-offset-4 hover:underline"
        >
          Wachtwoord vergeten?
        </Link>
        <Link
          href="/login/lost-2fa"
          className="text-burgundy underline-offset-4 hover:underline"
        >
          Geen toegang tot je authenticator?
        </Link>
      </div>

      <p className="mt-8 text-xs leading-relaxed text-ink-500">
        Chefs en klanten gebruiken altijd de eenmalige inloglink. Interne
        medewerkers kunnen na hun eerste setup ook met wachtwoord + 2FA
        inloggen. Onbekende of nog niet geactiveerde adressen ontvangen
        geen mail.
      </p>

      <p className="mt-6 text-sm text-ink-700">
        Lukt het niet? <CallOffice />
      </p>
    </div>
  );
}
