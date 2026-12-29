/**
 * Portal-invite flow.
 *
 * "Invite to portal" = create a User row for a chef or client, link it via
 * chef.userId / client.userId, and (when activated) send the PortalInviteEmail
 * so they know they can log in.
 *
 * Two-step by design:
 *   1. inviteChefToPortal(chefId, actingUserId)
 *      → creates User(email=chef.email, kind='chef', status='invited')
 *      → links chefs.userId
 *      → audit-logs
 *      → DOES NOT email yet (status='invited' = can't log in)
 *
 *   2. activatePortalUser(userId, actingUserId)
 *      → flips status to 'active'
 *      → sends PortalInviteEmail to chef/client
 *      → audit-logs
 *
 * Why two steps: the owner reviews the invite before activating. Catches typos
 * in email addresses, lets the owner coordinate (e.g. tell chef in person
 * before they get an email out of nowhere).
 */

import { and, eq, gt, inArray, isNull, max, ne, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db } from "@/lib/db/client";
import { assertImpersonationAllowed } from "@/lib/domain/impersonation";
import { mayKnow, type Rights } from "@/lib/domain/new-people";
import {
  recordAuditCore,
  recordAuditFromRequest,
  stampFromRequest,
} from "@/lib/audit";
import { withTx, type TxConn } from "@/lib/db/tx";
import {
  auditLog,
  chefs,
  clients,
  emailMessages,
  roles,
  userRoles,
  users,
} from "@/lib/db/schema";
import { sendEmail } from "@/lib/email";
import { recordEmailMessage } from "@/lib/integrations";
import { env } from "@/lib/env";
import { isValidEmail } from "@/lib/forms/validation";
import { PortalInviteEmail } from "@/emails/PortalInviteEmail";

export type InviteResult =
  | {
      ok: true;
      userId: string;
      alreadyExisted: boolean;
      /** This login works already: there is nothing left to activate. */
      alreadyActive?: true;
      /** Only from `inviteInternalStaff`: false when a new colleague got no welcome mail. */
      emailSent?: boolean;
    }
  /** `error` is the Dutch sentence, `code` says which refusal it is. */
  | { ok: false; error: string; code?: InviteRefusal };

export type InviteRefusal = "gone" | "no_email" | "login_taken";

type PortalKind = "chef" | "client";
// Only `id`, `userId`, `email`, `updatedAt` and `deletedAt` are used here, and both tables have those.
const TABLES = { chef: chefs, client: clients } as unknown as Record<PortalKind, typeof chefs>;
/** What a person is called in the login, and what their record is called in the office. */
const LOGIN_NAME = {
  chef: sql<string>`${chefs.fullName}`,
  client: sql<string>`coalesce(${clients.contactName}, ${clients.companyName})`,
};
const RECORD_NAME = { chef: sql<string>`${chefs.fullName}`, client: sql<string>`${clients.companyName}` };
const KIND_WORDS = { internal: "medewerker", chef: "chef", client: "klant" };
const NOBODY: Rights = new Set();

/**
 * Whose login an e-mail address is, for on the screen: "Hotel Zon (klant)". Null when it is nobody's.
 * `rights` are those of the reader: who may not know this chef or client reads "een chef" or "een klant".
 */
export async function loginHolder(
  email: string,
  rights: Rights,
  conn: typeof db | TxConn = db,
): Promise<string | null> {
  const [user] = await conn
    .select({ id: users.id, name: users.name, email: users.email, kind: users.kind })
    .from(users)
    .where(eq(users.email, email.trim().toLowerCase()))
    .limit(1);
  if (!user) return null;
  if (user.kind !== "internal" && !mayKnow(user.kind, rights)) return `een ${KIND_WORDS[user.kind]}`;
  const records =
    user.kind === "internal"
      ? []
      : await conn
          .select({ name: RECORD_NAME[user.kind] })
          .from(TABLES[user.kind])
          .where(eq(TABLES[user.kind].userId, user.id))
          .limit(1);
  return `${records[0]?.name ?? user.name ?? user.email} (${KIND_WORDS[user.kind]})`;
}

/** Without a name: this file does not know what the one who reads it may see. A page adds `loginHolder`. */
const loginTaken = async (email: string, conn: typeof db | TxConn) => ({
  ok: false as const,
  code: "login_taken" as const,
  error: `Dit e-mailadres hoort al bij de login van ${await loginHolder(email, NOBODY, conn)}.`,
});

/**
 * The login for a chef or client: a new one, or one with this address that nobody uses yet.
 * One login opens one record, so a login that is already in use is refused.
 *
 * The record and the login are locked: two clicks, or two records with the same address, wait for each other.
 */
async function invite(kind: PortalKind, recordId: string, actingUserId: string): Promise<InviteResult> {
  const table = TABLES[kind];
  const who = kind === "chef" ? "Deze chef" : "Deze klant";
  const audit = await stampFromRequest({
    userId: actingUserId,
    action: "portal.invite",
    resource: "users",
    after: { [`${kind}Id`]: recordId, kind },
  });
  return withTx(async (tx): Promise<InviteResult> => {
    const [record] = await tx
      .select({ name: LOGIN_NAME[kind], email: table.email, userId: table.userId })
      .from(table)
      .where(and(eq(table.id, recordId), isNull(table.deletedAt)))
      .for("update");
    if (!record) return { ok: false, code: "gone", error: `${who} bestaat niet (meer).` };
    const answer = (login: { id: string; status: string }, alreadyExisted: boolean): InviteResult => ({
      ok: true,
      userId: login.id,
      alreadyExisted,
      ...(login.status === "active" ? { alreadyActive: true as const } : {}),
    });
    const columns = { id: users.id, kind: users.kind, status: users.status };
    if (record.userId) {
      const [own] = await tx.select(columns).from(users).where(eq(users.id, record.userId));
      if (own) return answer(own, true);
    }
    // Only a new login needs the address on the profile. One that is there has its own.
    const email = record.email?.trim().toLowerCase();
    if (!email) {
      return { ok: false, code: "no_email", error: `${who} heeft geen e-mailadres. Voeg er een toe op het profiel.` };
    }

    await tx
      .insert(users)
      .values({ email, name: record.name, kind, status: "invited" })
      .onConflictDoNothing({ target: users.email });
    const [user] = await tx.select(columns).from(users).where(eq(users.email, email)).for("update");
    if (!user || user.kind !== kind) return loginTaken(email, tx);
    const [holder] = await tx.select({ id: table.id }).from(table).where(eq(table.userId, user.id)).limit(1);
    if (holder) return loginTaken(email, tx);

    await tx.update(table).set({ userId: user.id, updatedAt: new Date() }).where(eq(table.id, recordId));
    await recordAuditCore({ ...audit, resourceId: user.id, after: { ...(audit.after as object), email } }, tx);
    return answer(user, false);
  });
}

export async function inviteChefToPortal(chefId: string, actingUserId: string): Promise<InviteResult> {
  return invite("chef", chefId, actingUserId);
}

export async function inviteClientToPortal(clientId: string, actingUserId: string): Promise<InviteResult> {
  return invite("client", clientId, actingUserId);
}

/**
 * Activate an invited user — flips status to active + sends the
 * PortalInviteEmail so they know they can log in.
 */
export type ActivateResult =
  /** `emailError` is for the log, not for on the screen. `alreadyActive`: nothing was done. */
  | { ok: true; emailSent: boolean; emailError?: string; alreadyActive?: true }
  /** `withdrawn`: only with `onlyInvited`. */
  | { ok: false; error: string; withdrawn?: true };

export async function activatePortalUser(
  userId: string,
  actingUserId: string,
  /** `onlyInvited`: a login whose access was withdrawn stays closed. Without it this gives the access back. */
  { onlyInvited = false }: { onlyInvited?: boolean } = {},
): Promise<ActivateResult> {
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) return { ok: false, error: "Dit account bestaat niet (meer)." };

  const audit = await stampFromRequest({
    userId: actingUserId,
    action: ACTIVATED,
    resource: "users",
    resourceId: userId,
    // A mail has to follow. Whatever happens after this, `missedWelcome` sees that it did not.
    ...(user.kind !== "internal" && { after: { welcomeMail: true } }),
  });
  // Together: a login that works without its line in the log would never get its welcome mail.
  const activated = await withTx(async (tx) => {
    const [row] = await tx
      .update(users)
      .set({
        status: "active",
        permissionsVersion: sql`${users.permissionsVersion} + 1`, // bump so any cached JWTs invalidate
        updatedAt: new Date(),
      })
      .where(and(eq(users.id, userId), onlyInvited ? eq(users.status, "invited") : ne(users.status, "active")))
      .returning();
    if (row) await recordAuditCore(audit, tx);
    return row;
  });
  if (!activated) {
    const [now] = await db.select({ status: users.status }).from(users).where(eq(users.id, userId));
    if (!now) return { ok: false, error: "Dit account bestaat niet (meer)." };
    if (now.status !== "active") return { ok: false, withdrawn: true, error: "De toegang van dit account is ingetrokken." };
    return { ok: true, emailSent: false, alreadyActive: true };
  }

  // Activation already succeeded. We DON'T block on the welcome email, but we DO report
  // whether it actually sent — so the admin is never left thinking it went out when it
  // did not (the silent-failure trap this fix closes).
  if (!activated.email) return { ok: true, emailSent: false, emailError: "geen e-mailadres bekend" };
  if (activated.kind === "internal") return { ok: true, emailSent: false };
  return { ok: true, ...(await mailWelcome(activated, actingUserId)) };
}

/** The welcome mail to a chef or client. When it does not leave, the log says why. */
async function mailWelcome(
  user: typeof users.$inferSelect,
  actingUserId: string,
): Promise<{ emailSent: boolean; emailError?: string }> {
  let emailSent = false;
  let emailError: string | undefined;
  try {
    const send = await sendEmail({
      to: user.email,
      subject:
        user.kind === "chef"
          ? "Welkom bij Chef & Serve — toegang tot je chefportaal"
          : "Welkom bij Chef & Serve — toegang tot je klantportaal",
      react: PortalInviteEmail({
        recipientName: user.name ?? user.email,
        recipientKind: user.kind as "chef" | "client",
        loginUrl: `${env.NEXT_PUBLIC_APP_URL}/login`,
      }),
      // One mail for every time a login is switched on, also when it is sent again: the mail service may
      // have taken the first one and answered too late. Another address or a new start is another number.
      idempotencyKey: `portal-welcome-${user.id}-${user.permissionsVersion}`,
    });
    if (send.ok) {
      emailSent = true;
      // PR-AUDIT-4: track the welcome/invite send.
      await recordEmailMessage({
        providerMessageId: send.id,
        toEmail: user.email,
        template: "PortalInviteEmail",
        eventKey: "portal_invite",
        entityType: "users",
        entityId: user.id,
        userId: user.id,
      });
    } else {
      emailError = send.error;
    }
  } catch (e) {
    emailError = e instanceof Error ? e.message : String(e);
  }

  if (!emailSent) await noteMissingMail(actingUserId, user.id, user.email, emailError);
  return { emailSent, emailError };
}

/**
 * Of these logins: the ones that were switched on without a welcome mail after it, and who did not log in
 * since. Lines from before the mail was announced in the log count only when they say that it failed.
 */
export async function missedWelcome(userIds: string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const signIns = alias(auditLog, "sign_ins");
  const starts = alias(auditLog, "starts");
  // From the last time it was switched on. A mail that left counts, also when somebody else's try failed after it.
  const lastStart = db
    .select({ at: max(starts.createdAt) })
    .from(starts)
    .where(and(eq(starts.action, ACTIVATED), eq(starts.resourceId, auditLog.resourceId)));
  const since = sql`coalesce(${lastStart}, ${auditLog.createdAt})`;
  const rows = await db
    .selectDistinct({ userId: auditLog.resourceId })
    .from(auditLog)
    .where(
      and(
        or(
          eq(auditLog.action, MAIL_FAILED),
          and(eq(auditLog.action, ACTIVATED), sql`${auditLog.after} ->> 'welcomeMail' = 'true'`),
        ),
        inArray(auditLog.resourceId, userIds),
        notExists(
          db
            .select({ id: emailMessages.id })
            .from(emailMessages)
            .where(
              and(
                eq(emailMessages.entityType, "users"),
                eq(emailMessages.entityId, auditLog.resourceId),
                eq(emailMessages.eventKey, "portal_invite"),
                gt(emailMessages.createdAt, since),
              ),
            ),
        ),
        notExists(
          db
            .select({ id: signIns.id })
            .from(signIns)
            .where(
              and(
                eq(signIns.action, "auth.signin"),
                eq(signIns.userId, auditLog.resourceId),
                gt(signIns.createdAt, since),
              ),
            ),
        ),
      ),
    );
  return new Set(rows.map((row) => row.userId!));
}

/** The welcome mail for a login that works already, when the first one did not leave. Otherwise nothing. */
export async function mailWelcomeAgain(userId: string, actingUserId: string): Promise<ActivateResult> {
  const user = await db.query.users.findFirst({ where: and(eq(users.id, userId), eq(users.status, "active")) });
  if (!user || user.kind === "internal") return { ok: false, error: "Dit account bestaat niet (meer)." };
  if (!(await missedWelcome([userId])).has(userId)) return { ok: true, emailSent: false, alreadyActive: true };
  return { ok: true, ...(await mailWelcome(user, actingUserId)) };
}

const ACTIVATED = "users.activate";
const MAIL_FAILED = "portal.invite_email_failed";
/** In the audit log too: that is where somebody looks for what happened to an account. */
async function noteMissingMail(actingUserId: string, userId: string, toEmail: string, emailError?: string) {
  console.error("[portal-invite] welcome mail NOT sent:", emailError);
  await recordAuditFromRequest({
    userId: actingUserId,
    action: MAIL_FAILED,
    resource: "users",
    resourceId: userId,
    after: { emailError, toEmail },
  }).catch(() => {});
}

/**
 * PR-A: invite a new internal staff member.
 *
 * Creates a user row with kind=internal, status=active (skips the
 * "invited" pause used for chef/client), links the user_role row for
 * the requested role, and sends a PortalInviteEmail with internal copy.
 *
 * The forced setup wizard in middleware takes care of the actual
 * security: invited user can ONLY reach /admin/account/setup/* until
 * they've set password + 2FA + saved recovery codes.
 *
 * Authority check is the caller's responsibility — invoking server
 * action must verify `requireRole("super_admin")` first.
 */
export async function inviteInternalStaff(args: {
  email: string;
  name: string;
  /** any seeded role key (existence is validated below). */
  role: string;
  actingUserId: string;
}): Promise<InviteResult> {
  await assertImpersonationAllowed();
  const email = args.email.trim().toLowerCase();
  if (!isValidEmail(email)) return { ok: false, error: "E-mailadres: dit is geen e-mailadres. Schrijf het zo: naam@bedrijf.nl." };
  if (!args.name.trim()) return { ok: false, error: "Naam: vul dit veld in." };

  // Lookup the role row
  const roleRow = await db.query.roles.findFirst({
    where: eq(roles.key, args.role),
  });
  if (!roleRow) {
    return { ok: false, error: "Rol: deze rol bestaat niet (meer). Kies een andere." };
  }

  const auditBase = await stampFromRequest({
    userId: args.actingUserId,
    action: "users.invite_internal",
    resource: "users",
    after: { email, name: args.name.trim(), role: args.role },
  });

  // Atomic: create the user (active immediately — wizard middleware gates
  // access) + link the role + audit, all in one transaction.
  const newUserId = await withTx(async (tx) => {
    const [newUser] = await tx
      .insert(users)
      .values({
        email,
        name: args.name.trim(),
        kind: "internal",
        status: "active",
      })
      .onConflictDoNothing({ target: users.email })
      .returning({ id: users.id });
    if (!newUser) return null;

    await tx.insert(userRoles).values({
      userId: newUser.id,
      roleId: roleRow.id,
      grantedBy: args.actingUserId,
    });

    await recordAuditCore({ ...auditBase, resourceId: newUser.id }, tx);
    return newUser.id;
  });
  if (!newUserId) return loginTaken(email, db);

  // Best-effort invite email (post-commit). The account stands, also when the mail does not go out.
  let emailSent = false;
  let emailError: string | undefined;
  try {
    const send = await sendEmail({
      to: email,
      subject: "Welkom bij Chef & Serve — toegang tot het medewerkersportaal",
      react: PortalInviteEmail({
        recipientName: args.name.trim(),
        recipientKind: "internal",
        loginUrl: `${env.NEXT_PUBLIC_APP_URL}/login`,
      }),
    });
    // PR-AUDIT-4: track the internal-staff invite send.
    if (send.ok) {
      emailSent = true;
      await recordEmailMessage({
        providerMessageId: send.id,
        toEmail: email,
        template: "PortalInviteEmail",
        eventKey: "portal_invite",
        entityType: "users",
        entityId: newUserId,
        userId: newUserId,
      });
    } else {
      emailError = send.error;
    }
  } catch (e) {
    emailError = e instanceof Error ? e.message : String(e);
  }
  if (!emailSent) await noteMissingMail(args.actingUserId, newUserId, email, emailError);

  return { ok: true, userId: newUserId, alreadyExisted: false, emailSent };
}

/** Disable a portal user (keeps the row, blocks login). */
export async function disablePortalUser(
  userId: string,
  actingUserId: string,
): Promise<{ ok: true }> {
  await assertImpersonationAllowed();
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) return { ok: true };

  const auditBase = await stampFromRequest({
    userId: actingUserId,
    action: "users.disable",
    resource: "users",
    resourceId: userId,
  });
  // Atomic: disable + bump permissionsVersion (kills sessions) + audit together.
  await withTx(async (tx) => {
    await tx
      .update(users)
      .set({
        status: "disabled",
        permissionsVersion: user.permissionsVersion + 1,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));
    await recordAuditCore(auditBase, tx);
  });

  return { ok: true };
}
