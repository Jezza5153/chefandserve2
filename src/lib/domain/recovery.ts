/**
 * Recovery orchestration — PR-C.
 *
 * One entry per intent. Each:
 *   1. Looks up the user (lowered email, exact match)
 *   2. Confirms they are internal + active (otherwise silent no-op)
 *   3. Mints a recovery intent token (15 min, single-use)
 *   4. Sends RecoveryEmail with /recover/<intent>?token=<token>
 *   5. Audit-logs auth.recovery_requested
 *
 * Steps 3 to 5 come after the answer to the browser, so a known address does not take longer.
 *
 * Important: NEVER throw for unknown email + NEVER reveal known/unknown via
 * a different return shape. The caller redirects the user to the same /verify
 * page regardless. Email enumeration would let attackers map active internal
 * staff addresses.
 *
 * Why "internal only": chefs and klanten authenticate purely via magic-link;
 * they have no password and no TOTP to recover. Exposing recovery for those
 * kinds would just leak the email-exists signal.
 */

import { eq } from "drizzle-orm";
import { after } from "next/server";

import { db } from "@/lib/db/client";
import { recordAuditFromRequest } from "@/lib/audit";
import { users } from "@/lib/db/schema";
import { sendEmail } from "@/lib/email";
import { recordEmailMessage } from "@/lib/integrations";
import { createIntent, type RecoveryIntentKind } from "@/lib/recovery-intents";

import { RecoveryEmail } from "@/emails/RecoveryEmail";

export async function requestRecovery(args: {
  email: string;
  intent: RecoveryIntentKind;
  /** Full origin like https://chefandserve.vercel.app — comes from headers().host. */
  origin: string;
}): Promise<void> {
  const email = args.email.trim().toLowerCase();
  if (!email || !email.includes("@")) return; // silent no-op for invalid input

  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      kind: users.kind,
      status: users.status,
      totpEnabled: users.totpEnabled,
      passwordHash: users.passwordHash,
    })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  // Silent for unknown email — same UI feedback as known/unknown.
  if (!user) return;

  // Recovery only makes sense for internal users with the relevant credential
  // already set up. For password recovery we need them to have password +
  // TOTP (otherwise nothing to recover OR no 2nd factor to require). For
  // TOTP recovery we need TOTP to actually be enabled.
  if (user.kind !== "internal") return;
  if (user.status !== "active") return;
  if (args.intent === "password" && (!user.passwordHash || !user.totpEnabled)) {
    return;
  }
  if (args.intent === "totp" && !user.totpEnabled) return;

  const send = () =>
    sendRecovery(user, args.intent, args.origin).catch((e) =>
      console.error("[recovery] mail failed:", e instanceof Error ? e.message : "unknown"),
    );
  try {
    after(send);
  } catch {
    // Only inside a request of Next, so not in a test.
    await send();
  }
}

async function sendRecovery(
  user: { id: string; email: string; name: string | null },
  intent: RecoveryIntentKind,
  origin: string,
): Promise<void> {
  const token = await createIntent(user.id, intent);
  const path = intent === "password" ? "/recover/password" : "/recover/2fa";
  const recoveryUrl = `${origin.replace(/\/+$/, "")}${path}?token=${token}`;

  const send = await sendEmail({
    to: user.email,
    subject:
      intent === "password"
        ? "Herstel je wachtwoord voor Chef & Serve"
        : "Herstel je 2FA voor Chef & Serve",
    react: RecoveryEmail({
      recipientName: user.name ?? user.email,
      intent,
      recoveryUrl,
    }),
  });
  if (send.ok) {
    await recordEmailMessage({
      providerMessageId: send.id,
      toEmail: user.email,
      template: "RecoveryEmail",
      entityType: "users",
      entityId: user.id,
      userId: user.id,
    });
  }

  // Best-effort audit. We log SUCCESS distinctly from REQUEST so an attacker
  // brute-forcing emails can't tell which got delivered (they only see the
  // /verify redirect, never the audit log).
  await recordAuditFromRequest({
    userId: user.id,
    action: "auth.recovery_requested",
    resource: "users",
    resourceId: user.id,
    after: {
      intent,
      emailSent: send.ok,
      // Keep the email logged purely for forensics on the user's own row.
      targetEmail: user.email,
    },
  })
    .catch(() => {});

  // Resend handles its own quota; don't surface errors to caller. The plan
  // is to let the /verify generic-success page tell the user "check your
  // inbox" regardless of whether send succeeded — they re-try if no mail.
}
