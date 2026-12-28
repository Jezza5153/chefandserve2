/** portal.invite: a login for one chef or client, and the welcome mail with it. */
import { eq } from "drizzle-orm";
import { z } from "zod";

import { refuse } from "@/lib/ai/tools/acting/typed-set";
import { defineTool } from "@/lib/ai/tools/registry";
import { db } from "@/lib/db/client";
import { chefs, clients, users } from "@/lib/db/schema";
import { findChefRow } from "@/lib/domain/chef-edit";
import { findClientRow } from "@/lib/domain/client-edit";
import { activatePortalUser, inviteChefToPortal, inviteClientToPortal, loginHolder } from "@/lib/domain/portal-invites";

const invite = z.object({
  kind: z.enum(["chef", "client"]).describe("Chef of klant"),
  id: z.string().min(1).describe("Id van de chef (chefs.find) of klant (clients.find)"),
});
export type Invite = z.infer<typeof invite>;

/** Who is invited and on which address, or an error that says why that cannot be done. */
export async function readInvite({ kind, id }: Invite, rights: ReadonlySet<string>) {
  if (!rights.has(`${kind}s.write`)) refuse(`Je mag geen ${kind === "chef" ? "chefs" : "klanten"} uitnodigen.`);
  const chef = kind === "chef" ? await findChefRow(id) : undefined;
  const client = kind === "client" ? await findClientRow(id) : undefined;
  const found = chef ?? client ?? refuse(kind === "chef" ? "Deze chef bestaat niet (meer)." : "Deze klant bestaat niet (meer).");
  const name = chef?.fullName ?? client!.companyName;
  const [login] = found.userId ? await db.select({ email: users.email, status: users.status }).from(users).where(eq(users.id, found.userId)) : [];
  if (login?.status === "active") refuse(`${name} kan al inloggen, met ${login.email}.`);
  const blocked = `Het account van ${name} is geblokkeerd. Teruggeven doe je zelf, op de pagina van deze ${kind === "chef" ? "chef" : "klant"}.`;
  if (login?.status === "disabled") refuse(blocked);
  const email = (login?.email ?? found.email)?.trim().toLowerCase();
  if (!email) return refuse(`${name} heeft geen e-mailadres. Zet er eerst een op het profiel.`);
  // A login with this address that is nobody's yet becomes theirs. One that is in use never does.
  const table = kind === "chef" ? chefs : clients;
  const [taken] = login ? [] : await db.select({ kind: users.kind, status: users.status, recordId: table.id }).from(users).leftJoin(table, eq(table.userId, users.id)).where(eq(users.email, email));
  if (taken && (taken.kind !== kind || taken.recordId)) refuse(`${email} is al de login van ${await loginHolder(email, rights)}. Eén login hoort bij één profiel.`);
  if (taken?.status === "disabled") refuse(blocked);
  return { id: found.id, name, email, waiting: login?.status === "invited" };
}

export const portalInvite = defineTool({
  name: "portal.invite",
  title: "Uitnodigen voor het portaal",
  description:
    "Geeft één chef of klant een login en mailt dat ze kunnen inloggen. Voor 'nodig Kees uit voor de app' of 'geef Hotel A toegang'. Ook als er al een uitnodiging klaarstond die nog niet actief is. Niet voor een geblokkeerd account, een nieuw wachtwoord of een collega van kantoor: dat doet iemand op de pagina.",
  risk: "outbound",
  permission: { resource: "chefs", action: "write" },
  input: invite,
  describeAction: ({ kind }) => `Een ${kind === "chef" ? "chef" : "klant"} uitnodigen voor het portaal.`,
  run: async (input, { actor }) => {
    const { id, name, email } = await readInvite(input, actor.effectivePerms);
    const by = actor.requestedByUserId;
    const invited = await (input.kind === "chef" ? inviteChefToPortal : inviteClientToPortal)(id, by);
    if (!invited.ok) return refuse(invited.error);
    const active = await activatePortalUser(invited.userId, by);
    if (!active.ok) return refuse(active.error);
    return {
      data: { [`${input.kind}Id`]: id, mailSent: active.emailSent },
      summary: active.emailSent
        ? `${name} kan inloggen en heeft een mail gekregen op ${email}.`
        : active.alreadyActive
          ? `${name} kon al inloggen. Er is geen mail verstuurd.`
          : `${name} kan inloggen, maar de mail naar ${email} is niet verstuurd. Laat het zelf weten.`,
    };
  },
});
