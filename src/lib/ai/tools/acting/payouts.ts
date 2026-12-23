/** Deciding on what a chef asks: an own invoice, a claim or holiday pay. Never paying it. */
import { and, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { db } from "@/lib/db/client";
import { chefExpenseClaims, chefs, chefVacationRequests, clients, shifts } from "@/lib/db/schema";
import { getInvoiceToCheck, tickedAtStart } from "@/lib/domain/chef-invoice-check";
import { checkInvoice, vatProblem } from "@/lib/domain/chef-invoice-sums";
import { decideChefInvoice } from "@/lib/domain/chef-invoices";
import { decideExpenseClaim, decideVacationRequest } from "@/lib/domain/chef-requests";
import { formatEuro } from "@/lib/hours-labels";

const payout = z.object({
  kind: z.enum(["chef_invoice", "claim", "holiday_pay"]).describe("chef_invoice = factuur van een zzp-chef, claim = declaratie, holiday_pay = vakantiegeld"),
  id: z.string().describe("Het invoiceId of requestId, uit chefs.uitbetalingen"),
  decision: z.enum(["approve", "refuse"]).describe("approve = goedkeuren, refuse = afwijzen"),
  vatCents: z.number().int().min(0).optional().describe("Bij het goedkeuren van een factuur: de btw die erop staat, in centen. 0 = er staat geen btw op. Vraag het de gebruiker, verzin het niet"),
  clientPaysCents: z.number().int().positive().optional().describe("Bij het goedkeuren van een declaratie: wat de klant betaalt, in centen zonder btw. Weglaten = de kosten zijn voor ons"),
  note: z.string().max(1000).optional().describe("Bij afwijzen: waarom. De chef leest dit"),
});
export type PayoutInput = z.infer<typeof payout>;

const DECIDED = "Hierover is al beslist, of dit verzoek bestaat niet (meer).";
function refuse(why: string): never {
  throw new Error(why);
}

/** What a chef asks, looked up now, or an error that says why nothing can be decided. The card and the tool read it with this same function. */
export async function readPayout(input: PayoutInput) {
  const { id, decision } = input;
  const note = input.note?.trim() || undefined;
  if (decision === "refuse" && !note) refuse("Vraag waarom het wordt afgewezen: de chef leest de reden.");

  if (input.kind === "chef_invoice") {
    const found = await getInvoiceToCheck(id);
    if (found?.invoice.status !== "submitted") refuse(DECIDED);
    const { invoice, alike, open, waiting, approvedWithoutWork } = found;
    const asks = { kind: input.kind, chefId: invoice.chefId, chef: invoice.chefName, amountCents: invoice.amountCents, note };
    if (decision === "refuse") return { ...asks, decision };
    const { vatCents } = input;
    if (vatCents === undefined) refuse("Vraag hoeveel btw er op de factuur van de chef staat. Staat er geen btw op, dan is het 0.");
    const problem = vatProblem(invoice.amountCents, vatCents);
    if (problem) refuse(problem);
    const work = open.filter((w) => tickedAtStart(w, invoice));
    const expectedCents = work.reduce((sum, w) => sum + w.chefCents, 0);
    const { netCents, differenceCents, needsReason } = checkInvoice({ amountCents: invoice.amountCents, vatCents, expectedCents });
    if (needsReason) {
      refuse(
        `De chef vraagt ${formatEuro(netCents)} zonder btw, en voor deze periode staat ${formatEuro(expectedCents)} aan goedgekeurd werk open. Meer betalen dan dat gaat alleen op de pagina van de factuur, met een reden.`,
      );
    }
    return { ...asks, decision, invoice, vatCents, netCents, expectedCents, differenceCents, work, alike, waiting, approvedWithoutWork };
  }

  if (input.kind === "claim") {
    const [claim] = await db
      .select({ chefId: chefs.id, chef: chefs.fullName, amountCents: chefExpenseClaims.amountCents, category: chefExpenseClaims.category, hasReceipt: isNotNull(chefExpenseClaims.receiptR2Key).mapWith(Boolean), startsAt: shifts.startsAt, client: clients.companyName })
      .from(chefExpenseClaims)
      .innerJoin(chefs, eq(chefs.id, chefExpenseClaims.chefId))
      .leftJoin(shifts, eq(shifts.id, chefExpenseClaims.shiftId))
      .leftJoin(clients, eq(clients.id, shifts.clientId))
      .where(and(eq(chefExpenseClaims.id, id), eq(chefExpenseClaims.status, "pending")));
    if (!claim) refuse(DECIDED);
    const sellCents = decision === "approve" ? (input.clientPaysCents ?? null) : null;
    if (sellCents !== null && !claim.client) refuse("Deze declaratie hoort nog bij geen dienst, dus niemand kan de kosten betalen. Kies de dienst op de pagina Chef-verzoeken.");
    return { ...claim, kind: input.kind, decision, note, sellCents };
  }

  const [request] = await db
    .select({ chefId: chefs.id, chef: chefs.fullName, amountCents: chefVacationRequests.amountCents })
    .from(chefVacationRequests)
    .innerJoin(chefs, eq(chefs.id, chefVacationRequests.chefId))
    .where(and(eq(chefVacationRequests.id, id), eq(chefVacationRequests.status, "pending"), eq(chefVacationRequests.kind, "payout")));
  if (!request) refuse(DECIDED);
  return { ...request, kind: input.kind, decision, note };
}

const NOT_SAVED = "Er is niets beslist: er is intussen iets veranderd. Kijk opnieuw hoe het ervoor staat.";

export const payoutsDecide = defineTool({
  name: "payouts.decide",
  title: "Beslissen over geld voor een chef",
  description:
    "Keurt goed of wijst af wat één chef vraagt: een factuur van een zzp-chef, een declaratie of vakantiegeld. Kijk eerst wat er wacht (chefs.uitbetalingen). De kaart zet het gevraagde bedrag naast het werk dat nog openstaat; vraagt een chef meer dan dat, dan beslist iemand op de pagina. Dit betaalt niets uit: dat doet kantoor bij Payroll of Betalingen. De chef krijgt een melding. Vrije dagen lopen niet hierlangs.",
  risk: "financial",
  permission: { resource: "payroll", action: "write" },
  input: payout,
  describeAction: ({ decision }) => `Een verzoek om geld van een chef ${decision === "approve" ? "goedkeuren" : "afwijzen"}.`,
  run: async (input, { actor }) => {
    const { id } = input;
    const asked = await readPayout(input);
    const decidedBy = actor.requestedByUserId;
    const decision = asked.decision === "approve" ? "approved" : "rejected";
    const note = asked.note ?? null;
    let saved: boolean;
    if (asked.kind === "chef_invoice") {
      saved = (
        await decideChefInvoice(
          asked.decision === "refuse"
            ? { id, decidedBy, decision: "rejected", decisionNote: note }
            : { id, decidedBy, decision: "approved", vatCents: asked.vatCents, items: asked.work.map(({ key, chefCents }) => ({ key, chefCents })) },
        )
      ).ok;
    } else if (asked.kind === "claim") {
      saved = (await decideExpenseClaim({ id, decidedBy, decision, decisionNote: note, sellAmountCents: asked.sellCents })).ok;
    } else {
      saved = (await decideVacationRequest({ id, decidedBy, decision, decisionNote: note, mayDecidePayout: true })).ok;
    }
    if (!saved) refuse(NOT_SAVED);
    return {
      data: { id, chefId: asked.chefId },
      summary: decision === "approved" ? "Goedgekeurd. Er is nog niets betaald. De chef krijgt een melding." : "Afgewezen. De chef krijgt een melding met de reden.",
    };
  },
});
