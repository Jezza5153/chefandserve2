/**
 * Inviting several chefs to the portal in one go.
 *
 * Every chef goes through the same two steps as with the button on the own page (`portal-invites.ts`),
 * one after the other. The office first sees who gets a mail and who does not. The sending takes the
 * `group` of that list and stops when it is another one by then: a mail cannot be taken back.
 *
 * Safe to repeat. Who can log in already gets nothing, except when the welcome mail never left.
 */
import { createHash } from "node:crypto";

import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import { recordAuditFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { chefs, users } from "@/lib/db/schema";
import type { Rights } from "@/lib/domain/new-people";
import {
  activatePortalUser,
  inviteChefToPortal,
  loginHolder,
  mailWelcomeAgain,
  missedWelcome,
} from "@/lib/domain/portal-invites";
import { env } from "@/lib/env";
import { isValidEmail } from "@/lib/forms/validation";

/** The mail service takes a few mails a second and has a limit for a day. */
export const INVITES_AT_ONCE = 25;
/** So many ids still fit in an address. */
export const MAX_CHOSEN = 100;

export type Invitee = {
  id: string;
  name: string;
  /** Where the mail goes: the address of the login when there is one. */
  email: string;
  /** The address on the profile, when the login has another one. */
  onProfile?: string;
  /** The login works, but the first welcome mail did not leave. */
  again?: true;
};
export type InvitePreview = {
  /** Who gets a mail now. */
  now: Invitee[];
  /** Who comes after these: there are more than `INVITES_AT_ONCE`. */
  later: Invitee[];
  /** Who gets nothing, and why. */
  not: { id: string; name: string; why: string }[];
  /** `now` as one short code. Another chef or another address is another code. */
  group: string;
};

export const bulkInviteEnabled = (): boolean => env.BULK_INVITE_ENABLED === "true";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** The ids from an address, each once. What is no id is left out. */
export const chosenChefs = (typed: string | string[] | undefined): string[] => [
  ...new Set([typed ?? []].flat().filter((id) => UUID.test(id)).map((id) => id.toLowerCase())),
];

const address = (email: string | null | undefined) => email?.trim().toLowerCase() || null;
const CAN_LOG_IN = "kan al inloggen";

/** Who would get a mail. Sends nothing. */
export async function previewInvites(ids: string[], rights: Rights): Promise<InvitePreview> {
  const preview: InvitePreview = { now: [], later: [], not: [], group: "" };
  const rows =
    ids.length === 0
      ? []
      : await db
          .select({
            id: chefs.id,
            name: chefs.fullName,
            email: chefs.email,
            status: chefs.status,
            userId: users.id,
            login: users.status,
            loginEmail: users.email,
          })
          .from(chefs)
          .leftJoin(users, eq(users.id, chefs.userId))
          .where(and(inArray(chefs.id, ids), isNull(chefs.deletedAt)))
          .orderBy(asc(chefs.fullName), asc(chefs.id));

  const withoutLogin = rows.filter((row) => !row.userId).map((row) => address(row.email)).filter((email) => email !== null);
  const [missed, taken] = await Promise.all([
    missedWelcome(rows.filter((row) => row.login === "active").map((row) => row.userId!)),
    withoutLogin.length === 0
      ? []
      : db
          .select({ email: users.email, kind: users.kind, status: users.status, chefId: chefs.id })
          .from(users)
          .leftJoin(chefs, eq(chefs.userId, users.id))
          .where(inArray(users.email, withoutLogin)),
  ]);

  const to: Invitee[] = [];
  for (const { id, name, ...row } of rows) {
    const email = address(row.userId ? row.loginEmail : row.email);
    const refuse = (why: string) => void preview.not.push({ id, name, why });
    if (row.login === "active" && !missed.has(row.userId!)) refuse(CAN_LOG_IN);
    else if (row.login === "disabled") refuse("de toegang is ingetrokken. Teruggeven kan op het profiel");
    else if (row.status === "archived") refuse("staat op gearchiveerd");
    else if (!email) refuse("er staat geen e-mailadres op het profiel");
    else if (!isValidEmail(email)) {
      refuse(row.userId ? "het inlogadres klopt niet. De beheerder kan het aanpassen" : "het e-mailadres op het profiel klopt niet");
    } else if (row.userId) {
      const onProfile = address(row.email);
      to.push({
        id,
        name,
        email,
        ...(onProfile && onProfile !== email && { onProfile }),
        ...(row.login === "active" && { again: true as const }),
      });
    }
    else {
      const login = taken.find((user) => user.email === email);
      // A login of a chef that opens nothing yet becomes theirs. The office decides that on the own page.
      const free = !login || (login.kind === "chef" && !login.chefId && login.status === "invited");
      const same = rows.filter((other) => other.id !== id && !other.userId && address(other.email) === email);
      if (!free) refuse(`dit e-mailadres hoort al bij de login van ${await loginHolder(email, rights)}`);
      else if (same.length > 0) refuse(`heeft hetzelfde e-mailadres als ${same.map((other) => other.name).join(" en ")}`);
      else to.push({ id, name, email });
    }
  }
  if (rows.length < ids.length) {
    const gone = ids.filter((id) => !rows.some((row) => row.id === id));
    preview.not.push(...gone.map((id) => ({ id, name: "Verwijderde chef", why: "bestaat niet meer" })));
  }
  preview.now = to.slice(0, INVITES_AT_ONCE);
  preview.later = to.slice(INVITES_AT_ONCE);
  preview.group = createHash("sha256")
    .update(preview.now.map((chef) => `${chef.id} ${chef.email}`).sort().join("\n"))
    .digest("hex")
    .slice(0, 16);
  return preview;
}

/** What became of one chef: the mail left, only the login works, or nothing changed. */
export const OUTCOMES = {
  mailed: "de welkomstmail is verstuurd",
  no_mail:
    "kan inloggen, maar de welkomstmail is niet verstuurd. Probeer het opnieuw. De mail gaat naar het inlogadres: klopt dat niet, dan kan de beheerder het aanpassen",
  already: "was net al uitgenodigd. Er is geen tweede mail verstuurd",
  refused: "is niet uitgenodigd. Kijk op het profiel wat er aan de hand is",
} as const;
export type Outcome = keyof typeof OUTCOMES;

export type InviteAllResult =
  | { ok: true; results: { id: string; outcome: Outcome }[] }
  /** `changed`: somebody else would get a mail now than on the screen. */
  | { ok: false; error: string; changed?: true };

/** A page may take five minutes, and the mail service can be slow. Who is left stays on the list. */
const NO_NEW_ONE_AFTER_MS = 240_000;

/** Sends to everybody in `now` of the list that was on the screen. One who fails does not stop the others. */
export async function inviteChefs(args: {
  ids: string[];
  /** From the list that was on the screen. */
  group: string;
  actorUserId: string;
  rights: Rights;
}): Promise<InviteAllResult> {
  const no = (error: string) => ({ ok: false as const, error: `Er is niets verstuurd: ${error}` });
  if (!bulkInviteEnabled()) return no("samen uitnodigen staat nog uit.");
  const { now, group } = await previewInvites(args.ids, args.rights);
  if (now.length === 0) return no("niemand van deze chefs heeft nu nog een uitnodiging nodig.");
  if (group !== args.group) {
    const error = "de lijst is veranderd sinds je hem bekeek. Kijk hierboven wie nu een mail krijgt en verstuur dan opnieuw.";
    return { ...no(error), changed: true };
  }

  const results: { id: string; outcome: Outcome }[] = [];
  const started = Date.now();
  for (const chef of now) {
    if (Date.now() - started > NO_NEW_ONE_AFTER_MS) break;
    const outcome = await inviteOne(chef, args).catch((e): Outcome => {
      console.error("[bulk-invite] one chef failed:", e instanceof Error ? e.message : "unknown");
      return "refused";
    });
    results.push({ id: chef.id, outcome });
  }
  await recordAuditFromRequest({
    userId: args.actorUserId,
    action: "chefs.bulk_invited",
    resource: "chefs",
    resourceId: "bulk",
    after: { results },
  }).catch(() => {});
  return { ok: true, results };
}

async function inviteOne(chef: Invitee, by: { actorUserId: string; rights: Rights }): Promise<Outcome> {
  // The mails before this one can take minutes. Meanwhile somebody may have withdrawn the access of this
  // chef, put them in the archive or changed the address: then the mail on the screen is not theirs any more.
  const { now: [still], not: [left] } = await previewInvites([chef.id], by.rights);
  if (!still) return left?.why === CAN_LOG_IN ? "already" : "refused";
  if (still.email !== chef.email) return "refused";

  const invited = await inviteChefToPortal(chef.id, by.actorUserId);
  if (!invited.ok) return "refused";
  const done = chef.again
    ? await mailWelcomeAgain(invited.userId, by.actorUserId)
    : await activatePortalUser(invited.userId, by.actorUserId, { onlyInvited: true });
  if (!done.ok) return "refused";
  return done.emailSent ? "mailed" : done.alreadyActive ? "already" : "no_mail";
}
