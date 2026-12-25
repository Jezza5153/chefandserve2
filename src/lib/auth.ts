/**
 * Auth.js v5 configuration — magic-link via Resend, Drizzle adapter, JWT sessions.
 *
 * Key rules (founder spec, see BUILD_PLAN.md):
 *   - Seed-only login: signIn callback rejects unknown emails or status != 'active'
 *   - JWT carries userId, kind, roles[], permissionsVersion
 *   - On every JWT use we re-check permissionsVersion against DB to invalidate
 *     stale tokens after role changes (no waiting for token expiry)
 *   - signIn event writes to audit_log
 *
 * The decisions themselves live in `auth-guard.ts`.
 */

import { DrizzleAdapter } from "@auth/drizzle-adapter";
import NextAuth, { CredentialsSignin } from "next-auth";
import type { NextAuthConfig } from "next-auth";
import Credentials from "next-auth/providers/credentials";

import {
  loadUserWithRoles,
  mayGetLoginMail,
  passwordLogin,
  recheckToken,
  setupComplete,
} from "@/lib/auth-guard";
import { db } from "@/lib/db/client";
import {
  authAccounts,
  authSessions,
  authVerificationTokens,
  auditLog,
  users,
} from "@/lib/db/schema";
import { env } from "@/lib/env";
import { sendLoginMail } from "@/lib/login-mail";
import { extractClientIp } from "@/lib/rate-limit";

/** Too many tries. `code` tells the login page how long to wait. */
class LoginPaused extends CredentialsSignin {
  constructor(retryAfterSec: number) {
    super();
    this.code = `wait-${retryAfterSec}`;
  }
}

/* ---------- config ---------------------------------------------------- */

export const authConfig: NextAuthConfig = {
  // We re-implement the Resend provider inline so we can use our own
  // React Email template instead of Auth.js's default plain HTML.
  providers: [
    // PR-S2E — primary login flow for internal staff after wizard:
    // email + password + TOTP code (or single-use recovery code).
    Credentials({
      id: "password-totp",
      name: "Password + 2FA",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
        totp: { label: "2FA code", type: "text" },
      },
      authorize: async (credentials, request) => {
        const result = await passwordLogin({
          email: String(credentials?.email ?? ""),
          password: String(credentials?.password ?? ""),
          code: String(credentials?.totp ?? "").trim(),
          address: extractClientIp(request.headers),
        });
        if (result.ok) return result.user;
        if (result.retryAfterSec) throw new LoginPaused(result.retryAfterSec);
        return null;
      },
    }),
    {
      id: "resend",
      name: "Resend",
      type: "email",
      maxAge: 60 * 15, // 15-minute token lifetime
      from: env.RESEND_FROM_EMAIL,
      // Only reached for an address that may log in: see the signIn callback.
      sendVerificationRequest: sendLoginMail,
    },
  ],

  adapter: DrizzleAdapter(db, {
    usersTable: users,
    accountsTable: authAccounts,
    sessionsTable: authSessions,
    verificationTokensTable: authVerificationTokens,
  }),

  // JWT strategy — no DB lookup on every request (cheaper than DB sessions)
  session: { strategy: "jwt", maxAge: 60 * 60 * 24 * 7 }, // 7-day rolling

  secret: env.AUTH_SECRET,

  pages: {
    signIn: "/login",
    verifyRequest: "/verify",
    error: "/login",
  },

  callbacks: {
    /**
     * Gatekeeper. Auth.js calls this twice for a magic link: when the link is
     * asked for, and AFTER the user clicks it but BEFORE we issue a session.
     * Returning false aborts the sign-in; a string only sends the visitor there.
     *
     * Rule: only known users with status='active' may log in. Unknown emails and
     * 'invited'/'disabled' users are rejected. When asking for a link that must not
     * show, so they go where Auth.js sends everybody else: "check your e-mail".
     */
    async signIn({ user, email }) {
      if (!user.email) return false;
      if (email?.verificationRequest) {
        return (
          (await mayGetLoginMail(user.email)) ||
          "/api/auth/verify-request?provider=resend&type=email"
        );
      }
      const dbUser = await loadUserWithRoles(user.email);
      if (!dbUser) return false; // unknown email — block, no auto-create
      if (dbUser.status !== "active") return false; // invited/disabled — block
      return true;
    },

    /**
     * JWT enrichment + permissionsVersion invalidation.
     *
     * First sign-in: load user from DB, embed roles + permissionsVersion.
     * Subsequent requests: re-check permissionsVersion to detect role changes.
     */
    async jwt({ token, user, account, trigger }) {
      if (user?.email) {
        const dbUser = await loadUserWithRoles(user.email);
        if (!dbUser) return null; // shouldn't happen post signIn callback
        token.userId = dbUser.id;
        token.email = dbUser.email;
        token.name = dbUser.name ?? null;
        token.kind = dbUser.kind;
        token.roles = dbUser.roles;
        token.permissionsVersion = dbUser.permissionsVersion;
        token.totpEnabled = Boolean(dbUser.totpEnabled);
        token.hasPassword = Boolean(dbUser.passwordHash);
        token.totpEnrolledAtMs = dbUser.totpEnrolledAt
          ? new Date(dbUser.totpEnrolledAt).getTime()
          : null;
        // Which provider logged them in this session: "resend" (magic link) or
        // "password-totp". The middleware uses this to skip /verify-2fa for
        // magic-link logins (email possession = the factor). Set once at sign-in;
        // preserved across subsequent JWT reads (account is only present here).
        token.loginMethod = account?.provider ?? (token.loginMethod as string | undefined) ?? null;
        return token;
      }

      return recheckToken(token, trigger === "update");
    },

    /**
     * Expose useful fields on the session object (server + client).
     * Never expose individual permissions — the client only needs role names.
     */
    async session({ session, token }) {
      if (token && session.user) {
        session.user.id = (token.userId as string) ?? "";
        // Explicitly forward email/name from the JWT — Auth.js v5 doesn't
        // auto-merge them when the session callback returns a custom shape.
        // Without this, pages that read session.user.email (e.g. the 2FA
        // setup page's QR provisioning URI) crash on first render after
        // sign-in because the non-null assertion hits undefined.
        if (typeof token.email === "string") session.user.email = token.email;
        if (typeof token.name === "string" || token.name === null) {
          session.user.name = token.name;
        }
        session.user.kind = (token.kind as "internal" | "chef" | "client") ?? "internal";
        session.user.roles = (token.roles as string[]) ?? [];
        session.user.permissionsVersion =
          (token.permissionsVersion as number) ?? 1;
        session.user.totpEnabled = Boolean(token.totpEnabled);
        session.user.hasPassword = Boolean(token.hasPassword);
        session.user.totpEnrolledAtMs =
          typeof token.totpEnrolledAtMs === "number"
            ? token.totpEnrolledAtMs
            : null;
        session.user.loginMethod =
          typeof token.loginMethod === "string" ? token.loginMethod : null;
        // No rights at all before the setup is done. This also covers API routes,
        // which the middleware does not see.
        if (!setupComplete(session.user)) session.user.roles = [];
      }
      return session;
    },
  },

  events: {
    /**
     * Audit-log every successful sign-in. The IP/UA aren't available in the
     * event — they live on the request that triggered the sign-in. We log
     * what we have; PR-0F's middleware can enrich audit_log with IP/UA via
     * a wrapper helper.
     */
    async signIn({ user }) {
      if (!user?.id) return;
      await db.insert(auditLog).values({
        userId: user.id,
        action: "auth.signin",
        resource: "users",
        resourceId: user.id,
      });
    },
  },

  trustHost: true, // Vercel sets X-Forwarded-Host; trust it
};

export const { handlers, auth, signIn, signOut } = NextAuth(authConfig);
