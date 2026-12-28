/**
 * Money read tools — the assistant's window on cash (AI-CHECK fix).
 *
 * The full-AI audit's sharpest coverage finding: money was the worst-covered domain.
 * Zero tools touched the invoices table (the moment an invoice was created it left the
 * assistant's field of view), the ZZP-facturen/vakantiegeld/onkosten queues were
 * model-blind, and "welke klant is stil geworden" lived on exactly one page component.
 * All three are wrappers over domain functions that already exist.
 *
 * All read-only. Amounts in whole euros in summaries (owner-facing), cents in data.
 */
import { desc, eq, or, sql } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/lib/db/client";
import { clients, invoices } from "@/lib/db/schema";
import { invoiceDetail } from "@/lib/ai/read-model/invoice";
import { limitField, silenceField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { listPendingChefInvoices } from "@/lib/domain/chef-invoices";
import { listPendingChefRequests } from "@/lib/domain/chef-requests";
import { getQuietClients } from "@/lib/domain/intel";
import { getDebiteurenOuderdom, ouderdomSamenvatting } from "@/lib/domain/invoice-aging";
import { balance, isOutstanding } from "@/lib/domain/invoice-balance";
import { countAll } from "@/lib/domain/part-of-list";
import { amsterdamDayKey, daysBetweenKeys } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { shownInvoiceNumber } from "@/lib/invoice-labels";

const eur = (c: number) => `€${Math.round(c / 100).toLocaleString("nl-NL")}`;

export const invoicingOpen = defineTool({
  name: "invoicing.open",
  title: "Openstaande klantfacturen",
  description:
    "Klantfacturen die verstuurd en nog niet helemaal betaald zijn, met nummer, klant, wat er nog openstaat na deelbetalingen en creditfacturen en dagen sinds verzending, plus de ouderdom over al die facturen (nog niet vervallen, 1-30, 31-60, 61-90, 90+ dagen) en welke het langst TE LAAT zijn. Facturen in overleg (de klant is het er niet mee eens) staan apart: die tellen niet mee als te laat. Ook concepten die nog weg moeten. Voor 'welke facturen staan open / hoeveel geld staat er uit / wie moet ik bellen over een factuur'. Betaalde facturen staan niet in de lijst. Niet voor uren die nog op een factuur moeten (invoicing.unbilled) of geld dat naar chefs gaat (chefs.uitbetalingen). Met invoice krijg je één factuur met al zijn regels en betalingen, ook als die al betaald is.",
  risk: "read",
  permission: { resource: "invoices", action: "read" },
  input: z.object({
    invoice: z.string().max(60).optional().describe("Alleen deze factuur, met regels en betalingen: het nummer of het invoiceId"),
    includeDrafts: z.boolean().optional().describe("Ook concepten tonen. Standaard ja"),
    limit: limitField(50, 25),
  }),
  run: async (input) => {
    if (input.invoice) {
      const invoice = await invoiceDetail(input.invoice);
      if (!invoice) return { data: null, summary: "Er is geen factuur met dit nummer." };
      const { number, client, status, totalCents, next } = invoice;
      return { data: invoice, summary: `${number === "Concept" ? "Concept" : `Factuur ${number}`} voor ${client}, ${formatEuro(totalCents)} incl. btw: ${status}. ${next}` };
    }
    const rows = await db
      .select({
        id: invoices.id,
        clientId: invoices.clientId,
        number: invoices.number,
        client: clients.companyName,
        status: invoices.status,
        issuedAt: invoices.issuedAt,
        creditsInvoiceId: invoices.creditsInvoiceId,
        totalCents: invoices.totalCents,
        openCents: balance.openCents,
        disputedAt: invoices.disputedAt,
        sentAt: invoices.sentAt,
        createdAt: invoices.createdAt,
        total: countAll,
        waiting: sql<number>`(count(*) filter (where ${invoices.status} <> 'sent') over ())::int`,
      })
      .from(invoices)
      .leftJoin(clients, eq(clients.id, invoices.clientId))
      .where(input.includeDrafts === false ? isOutstanding : or(isOutstanding, eq(invoices.status, "draft")))
      .orderBy(desc(invoices.createdAt), invoices.id)
      .limit(input.limit ?? 25);

    const today = amsterdamDayKey(new Date());
    const shaped = rows.map((r) => ({
      invoiceId: r.id,
      clientId: r.clientId,
      number: shownInvoiceNumber(r.number),
      client: r.client,
      // Issued, but the mail did not get through: it has its number and is not with the client yet.
      status: r.status === "sent" ? "verstuurd" : r.issuedAt ? "staat vast, nog niet verstuurd" : "concept",
      ...(r.creditsInvoiceId ? { soort: "creditfactuur" } : {}),
      ...(r.disputedAt ? { inOverleg: true } : {}),
      totalCents: r.totalCents,
      ...(r.status === "sent" ? { openCents: r.openCents } : {}),
      daysOpen: r.sentAt ? daysBetweenKeys(amsterdamDayKey(r.sentAt), today) : null,
    }));
    const waiting = rows[0]?.waiting ?? 0;
    // De ouderdom komt uit een eigen query over ALLE openstaande facturen — de lijst
    // hierboven is afgekapt op `limit`, en een totaal over een pagina is geen totaal.
    const ouderdom = await getDebiteurenOuderdom(new Date());
    return {
      data: {
        count: rows[0]?.total ?? 0,
        outstandingCents: ouderdom.openCents,
        overdueCents: ouderdom.teLaatCents,
        ouderdom: ouderdom.bakken,
        inOverleg: ouderdom.inOverleg,
        oudsteVervallen: ouderdom.oudste,
        invoices: shaped,
      },
      lists: [{ field: "invoices", total: rows[0]?.total ?? 0 }],
      summary:
        shaped.length === 0 && ouderdom.openAantal === 0
          ? "Geen openstaande of concept-facturen."
          : `${ouderdomSamenvatting(ouderdom)}${waiting > 0 ? ` Daarnaast ${waiting} nog te versturen.` : ""}` +
            (ouderdom.teLaatAantal > 0
              ? " Noem bij een vraag over openstaand geld altijd de oudste eerst — die kost het meest."
              : ""),
    };
  },
});

export const chefsUitbetalingen = defineTool({
  name: "chefs.uitbetalingen",
  title: "Wachtende chef-uitbetalingen",
  description:
    "Wat er richting chefs op goedkeuring of betaling wacht: ingediende facturen van zzp-chefs, verzoeken om vakantiegeld en declaraties. Voor 'wie van de chefs wacht nog op geld / welke chef-facturen moet ik goedkeuren'. Niet voor de payroll-batches (payroll.read) of facturen aan klanten (invoicing.open).",
  risk: "read",
  permission: { resource: "payroll", action: "read" },
  input: z.object({}),
  run: async () => {
    const [invoicesPending, requests] = await Promise.all([
      listPendingChefInvoices(),
      listPendingChefRequests(),
    ]);
    const invTotal = invoicesPending.reduce((a, r) => a + r.amountCents, 0);
    const expTotal = requests.expenses.reduce((a, r) => a + r.amountCents, 0);
    const parts: string[] = [];
    if (invoicesPending.length) parts.push(`${invoicesPending.length} ZZP-factuur/facturen (${eur(invTotal)})`);
    if (requests.vacation.length) parts.push(`${requests.vacation.length} vakantiegeld-verzoek(en)`);
    if (requests.expenses.length) parts.push(`${requests.expenses.length} declaratie(s) (${eur(expTotal)})`);
    return {
      data: {
        chefInvoices: invoicesPending.map((r) => ({ invoiceId: r.id, chefId: r.chefId, chefName: r.chefName, amountCents: r.amountCents, status: r.status, submittedAt: r.submittedAt })),
        vacation: requests.vacation.map((r) => ({ requestId: r.id, chefId: r.chefId, chefName: r.chefName, kind: r.kind, amountCents: r.amountCents, startDate: r.startDate, endDate: r.endDate })),
        expenses: requests.expenses.map((r) => ({ requestId: r.id, chefId: r.chefId, chefName: r.chefName, category: r.category, amountCents: r.amountCents })),
      },
      summary: parts.length === 0 ? "Niets wacht op uitbetaling of goedkeuring richting chefs. 👍" : `Wacht op jou: ${parts.join(" · ")}.`,
    };
  },
});

export const clientsStil = defineTool({
  name: "clients.stil",
  title: "Klanten die al een tijd niet meer boekten",
  description:
    "Klanten die eerder boekten maar al een tijd geen dienst meer hebben gehad of gepland: laatste dienst, dagen geleden en aantal diensten. Wie het langst niet boekte staat bovenaan. Voor 'welke klant boekt niet meer / wie moet ik weer eens bellen'. Niet om een klant op te zoeken (clients.find), voor chefs (chefs.at_risk) of voor klanten die alleen in het oude systeem staan (ops.history).",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({
    thresholdDays: z.number().int().min(7).max(365).optional().describe("Hoeveel dagen geen dienst. Standaard 30"),
    sort: silenceField("boekte"),
    limit: limitField(25, 10),
  }),
  run: async ({ thresholdDays = 30, sort = "longest", limit = 10 }) => {
    const { rows, total } = await getQuietClients({ thresholdDays, sort, limit });
    const first = rows[0];
    return {
      data: { count: total, clients: rows },
      lists: [{ field: "clients", total }],
      summary: !first
        ? "Geen stille klanten — iedereen die eerder boekte heeft recent nog gepland."
        : `${total} klant(en) boekten ${thresholdDays} dagen of langer niet. ${sort === "longest" ? "Het langst stil" : "Het laatst nog geboekt"}: ${first.companyName} (${first.daysSince} dagen). Stel voor om te bellen en leg het gesprek vast met contacts.log.`,
    };
  },
});
