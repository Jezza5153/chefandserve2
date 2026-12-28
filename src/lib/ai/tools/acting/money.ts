/** What the assistant can do about invoices and payments, once "money" is in AI_ACTS. */
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { MAX_LINES, runLines } from "@/lib/ai/runtime/lines";
import { invoiceMadeStep } from "@/lib/ai/runtime/undo/money";
import type { ActingTools } from "@/lib/ai/tools/acting/area";
import { invoicesChange } from "@/lib/ai/tools/acting/invoice-change";
import { payoutsDecide } from "@/lib/ai/tools/acting/payouts";
import { dayField, mustReadDay } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { db } from "@/lib/db/client";
import { clients, invoices } from "@/lib/db/schema";
import { sendInvoice, type SendInvoiceResult } from "@/lib/domain/invoice-issue";
import { generateInvoiceForPeriod } from "@/lib/domain/invoicing";
import type { InvoicePreview } from "@/lib/domain/invoice-preview";
import { type DutchPeriod, getDutchPeriod } from "@/lib/dutch-time";
import { env } from "@/lib/env";

const WRITE = { resource: "invoices", action: "write" } as const;

/* ----- making concepts ------------------------------------------------------------- */

const prepare = z.object({
  from: dayField("Eerste dag van de periode"),
  to: dayField("Laatste dag van de periode"),
  clientIds: z.array(z.string()).max(MAX_LINES).optional().describe("Ids van klanten, uit invoicing.unbilled. Weglaten = iedereen met iets te factureren in deze periode"),
});
export type PrepareInput = z.infer<typeof prepare>;

/** The card and the tool read the period with this same function. */
export function readPeriod({ from, to }: Pick<PrepareInput, "from" | "to">): DutchPeriod {
  const [first, last] = [mustReadDay(from), mustReadDay(to)];
  if (first > last) throw new Error("De eerste dag ligt na de laatste.");
  return getDutchPeriod(first, last);
}

/** Why there is no invoice to make. */
export const NOT_MADE: Record<Exclude<InvoicePreview["outcome"], "created" | "extended">, string> = {
  exists: "alles van deze periode staat al op een factuur",
  empty: "niets te factureren in deze periode",
  below_zero: "komt door een correctie onder nul uit. Wacht tot er meer is, of maak een creditfactuur",
  zero: "telt op tot nul euro",
};

export const invoicesPrepare = defineTool({
  name: "invoices.prepare",
  title: "Conceptfacturen maken",
  description:
    "Maakt conceptfacturen voor een periode, één per klant: goedgekeurde uren met toeslagen, kosten en correcties die nog niet op een factuur staan. Voor 'maak de facturen van november klaar'. Er gaat niets naar de klant; versturen is daarna een aparte stap (invoices.send). De kaart laat per klant het bedrag zien en wat er nog mist om te versturen. Stond er al een concept, dan komt het daarbij.",
  risk: "financial",
  permission: WRITE,
  input: prepare,
  describeAction: () => "Conceptfacturen maken.",
  run: async ({ clientIds = [], ...typed }, { actor }) => {
    const { startKey, endKey } = readPeriod(typed);
    const names = new Map((await db.select({ id: clients.id, name: clients.companyName }).from(clients).where(inArray(clients.id, clientIds))).map((c) => [c.id, c.name]));
    const made: { invoiceId: string; klant?: string; totalCents: number }[] = [];
    const ran = await runLines(clientIds, async (clientId) => {
      const res = await generateInvoiceForPeriod({ clientId, periodStart: new Date(startKey), periodEnd: new Date(endKey), actorUserId: actor.requestedByUserId });
      if (!res.ok) return { ok: false, why: res.error === "client_not_found" ? "deze klant bestaat niet meer" : NOT_MADE[res.error] };
      if (res.status === "empty" || res.status === "exists") return { ok: false, why: NOT_MADE[res.status] };
      const { invoiceId, totalCents } = res;
      made.push({ invoiceId, klant: names.get(clientId), totalCents });
      return { ok: true, ids: [invoiceId], ...(res.status === "created" && { undo: [invoiceMadeStep(invoiceId, totalCents, names.get(clientId) ?? "een klant")] }) };
    });
    return { ...ran, data: { concepten: made }, summary: `${made.length} concept(en) klaargezet. Er is nog niets verstuurd.` };
  },
});

/* ----- sending ---------------------------------------------------------------------- */

/** Every one takes a PDF and a mail. */
export const MAX_SENT = 10;

export const NOT_SENT: Record<Exclude<Extract<SendInvoiceResult, { ok: false }>["error"], "email_failed">, string> = {
  not_found: "bestaat niet (meer)",
  not_sendable: "is al betaald of geannuleerd",
  no_recipient: "de klant heeft geen e-mailadres voor facturen",
  busy: "er wordt al een mail van verstuurd",
  already_sent: "is intussen al verstuurd",
  changed: "het totaal is intussen veranderd",
  missing: "er mist nog iets op de factuur",
};

export const invoicesSend = defineTool({
  name: "invoices.send",
  title: "Facturen versturen",
  description: `Verstuurt facturen naar de klant, hoogstens ${MAX_SENT} per keer: concepten, of één factuur die de klant al had nog een keer. Voor 'verstuur de facturen die klaarstaan'. Een concept krijgt dan zijn nummer en de datum van vandaag, en daarna verandert er niets meer aan. De kaart laat per factuur klant, bedrag en adres zien. Concepten maken doe je met invoices.prepare.`,
  risk: "financial",
  permission: WRITE,
  input: z.object({ invoiceIds: z.array(z.string()).min(1).max(MAX_SENT).describe("Ids van facturen, uit invoicing.open of invoices.prepare") }),
  describeAction: ({ invoiceIds }) => `${invoiceIds.length} factuur/facturen naar de klant sturen.`,
  run: async ({ invoiceIds }, { actor }) => {
    // Read before the first one goes: whoever changes the last one meanwhile did not see it on the card.
    const seen = new Map((await db.select({ id: invoices.id, sentAt: invoices.sentAt, totalCents: invoices.totalCents }).from(invoices).where(inArray(invoices.id, invoiceIds))).map((row) => [row.id, row]));
    const numbers: string[] = [];
    const ran = await runLines(invoiceIds, async (invoiceId) => {
      const { sentAt = null, totalCents } = seen.get(invoiceId) ?? {};
      const res = await sendInvoice({ invoiceId, actorUserId: actor.requestedByUserId, seenSentAt: sentAt, seenTotalCents: totalCents, portalBaseUrl: env.NEXT_PUBLIC_APP_URL });
      if (res.ok) {
        numbers.push(res.number);
        return { ok: true, ids: [invoiceId] };
      }
      // Without mail the next one would get its final number for nothing too.
      if (res.error === "email_failed") return { ok: false, stop: true, why: `factuur ${res.number} staat nu vast, maar de mail kwam niet aan. Verstuur hem opnieuw` };
      return { ok: false, why: NOT_SENT[res.error] };
    });
    return { ...ran, data: { verstuurd: numbers }, summary: `${numbers.length} van ${invoiceIds.length} verstuurd.` };
  },
});

export const invoiceRow = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];

export const moneyTools: ActingTools = { tools: [invoicesPrepare, invoicesSend, invoicesChange, payoutsDecide], replaces: {} };
