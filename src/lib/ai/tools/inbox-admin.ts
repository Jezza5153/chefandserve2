/**
 * Who can read which mailbox (/admin/system/inboxen). Only to look up: who may read somebody else's
 * mail is changed by a person on that page, never by the assistant.
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { listInboxesWithMembers } from "@/lib/domain/inboxes";

export const inboxesList = defineTool({
  name: "inboxes.list",
  title: "Inboxen & toegang",
  description:
    "Welke mailboxen (inboxen) er zijn en wie tot welke toegang heeft: per inbox het id, de naam, het adres en de leden. Voor 'wie ziet de planning-inbox'. Toegang geven of intrekken kan alleen een beheerder, op /admin/system/inboxen. Niet voor de berichten zelf (inbound.list). Read-only.",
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
