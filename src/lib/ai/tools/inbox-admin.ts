/**
 * Inbox-ACL tools (wave PR-7) — the inbox-access mapping (/admin/system/inboxen) via the
 * assistant: "wie heeft toegang tot welke inbox?" (read) and "geef Lisa toegang tot planning@"
 * (confirm-gated grant/revoke; permission system.write → the perms-ceiling limits execution to
 * super_admin — owners/planners get a clean "geen rechten" from the executor).
 */
import { z } from "zod";

import {
  grantInboxAccess,
  listInboxesWithMembers,
  revokeInboxAccess,
} from "@/lib/domain/inboxes";
import { defineTool } from "@/lib/ai/tools/registry";

export const inboxesList = defineTool({
  name: "inboxes.list",
  title: "Inboxen & toegang",
  description:
    "Welke mailboxen (inboxen) er zijn en wie tot welke toegang heeft: per inbox het id, de naam, het adres en de leden. Voor 'wie ziet de planning-inbox', en altijd vóór inboxes.grant_access of inboxes.revoke_access. Niet voor de berichten zelf (inbound.list). Read-only.",
  risk: "read",
  permission: { resource: "cockpit", action: "read" },
  input: z.object({}),
  run: async () => {
    const boxes = await listInboxesWithMembers();
    if (boxes.length === 0) {
      return {
        data: { count: 0, inboxes: [] },
        summary: "Nog geen inboxen ingesteld — iedereen met toegang ziet nu alle berichten. Instellen kan op /admin/system/inboxen.",
      };
    }
    const head = boxes
      .map((b) => `${b.label} (${b.address}): ${b.members.length ? b.members.map((m) => m.name ?? m.email).join(", ") : "alleen super_admin"}`)
      .join(" · ");
    return { data: { count: boxes.length, inboxes: boxes }, summary: `${boxes.length} inbox(en): ${head}.` };
  },
});

export const inboxesGrantAccess = defineTool({
  name: "inboxes.grant_access",
  title: "Inbox-toegang geven",
  description:
    "Geeft een medewerker toegang tot een inbox. Die ziet daarna alle berichten ervan, ook via de assistent. Alleen een super_admin kan dit. Niet om toegang af te nemen (inboxes.revoke_access). Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "system", action: "write" },
  input: z.object({
    inboxId: z.string().min(1, "inboxId is verplicht").describe("Id van de inbox (uuid), uit inboxes.list"),
    userEmail: z.string().email().describe("Het adres waarmee de medewerker inlogt"),
  }),
  describeAction: (i) => `Toegang tot inbox ${i.inboxId} geven aan ${i.userEmail}.`,
  run: async (input, ctx) => {
    const res = await grantInboxAccess({
      inboxId: input.inboxId,
      userEmail: input.userEmail,
      actorId: ctx.actor.requestedByUserId,
    });
    if (!res.ok) return { data: res, summary: `Niet gelukt: ${res.error}` };
    return { data: res, summary: `${input.userEmail} heeft nu toegang tot deze inbox.` };
  },
});

export const inboxesRevokeAccess = defineTool({
  name: "inboxes.revoke_access",
  title: "Inbox-toegang intrekken",
  description:
    "Neemt de toegang van een medewerker tot een inbox weer af. Die ziet de berichten ervan daarna niet meer. Alleen een super_admin kan dit. Niet om toegang te geven (inboxes.grant_access). Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "system", action: "write" },
  input: z.object({
    inboxId: z.string().min(1, "inboxId is verplicht").describe("Id van de inbox (uuid), uit inboxes.list"),
    userEmail: z.string().email().describe("Het adres waarmee het lid inlogt, uit inboxes.list"),
  }),
  describeAction: (i) => `Toegang tot inbox ${i.inboxId} intrekken voor ${i.userEmail}.`,
  run: async (input, ctx) => {
    const boxes = await listInboxesWithMembers();
    const box = boxes.find((b) => b.id === input.inboxId);
    if (!box) return { data: { ok: false }, summary: "Deze inbox bestaat niet (meer) — check inboxes.list." };
    const member = box.members.find((m) => m.email.toLowerCase() === input.userEmail.toLowerCase());
    if (!member) return { data: { ok: false }, summary: `${input.userEmail} is geen lid van ${box.label}.` };
    await revokeInboxAccess({ inboxId: input.inboxId, userId: member.userId, actorId: ctx.actor.requestedByUserId });
    return { data: { ok: true }, summary: `Toegang van ${input.userEmail} tot ${box.label} ingetrokken.` };
  },
});
