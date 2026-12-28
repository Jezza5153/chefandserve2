/** One tool for what a person does on the page of one invoice. */
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { invoiceDisputedStep, lineAddedStep, paymentAddedStep, remindersPausedStep } from "@/lib/ai/runtime/undo/money";
import { withoutChefText } from "@/lib/ai/read-model/invoice";
import { dayField, mustReadDay } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { db } from "@/lib/db/client";
import { clients, invoicePayments, invoices, type UndoStep } from "@/lib/db/schema";
import { balanceOf } from "@/lib/domain/invoice-balance";
import { closeDispute, openDispute, pauseReminders } from "@/lib/domain/invoice-followup";
import { addInvoiceLine, BTW_TARIEVEN, deleteInvoiceLine, listInvoiceLines, NOT_REMOVABLE, whyNoLine } from "@/lib/domain/invoice-lines";
import { registerPayment, reversePayment, type PaymentRefusal } from "@/lib/domain/invoice-payments";
import { voidInvoice } from "@/lib/domain/invoicing";
import { amsterdamDayKey } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { isDraftNumber } from "@/lib/invoice-labels";

const VAT = { "21": "2100", "9": "900", verlegd: "reverse_charged", vrijgesteld: "exempt" } as const;

const change = z.object({
  invoiceId: z.string().describe("Id van de factuur, uit invoicing.open"),
  action: z
    .enum(["add_line", "remove_line", "payment", "undo_payment", "dispute", "end_dispute", "pause_reminders", "resume_reminders", "void_concept"])
    .describe(
      "add_line/remove_line/void_concept = alleen op een concept; payment = er kwam geld binnen; undo_payment = die boeking was fout; dispute = de klant is het er niet mee eens; pause_reminders = de klant betaalt later",
    ),
  amountCents: z.number().int().optional().describe("In centen. Bij add_line zonder btw, een korting onder nul. Bij payment wat er binnenkwam; weglaten = alles wat openstaat"),
  kind: z.enum(["expense", "fee", "discount", "other"]).optional().describe("Bij add_line: doorbelaste kosten, vergoeding, korting of overig"),
  description: z.string().max(300).optional().describe("Bij add_line: wat de klant op de factuur leest"),
  vat: z.enum(["21", "9", "verlegd", "vrijgesteld"]).optional().describe("Bij add_line: de btw. Standaard 21"),
  lineId: z.string().optional().describe("Bij remove_line, uit invoicing.open met invoice"),
  paymentId: z.string().optional().describe("Bij undo_payment, uit invoicing.open met invoice"),
  date: dayField("Bij payment de dag van binnenkomst, standaard vandaag. Bij pause_reminders de laatste dag zonder herinnering").optional(),
  reason: z.string().max(1000).optional().describe("Bij dispute waar het over gaat, bij end_dispute wat er is afgesproken. Alleen voor kantoor"),
});
export type ChangeInput = z.infer<typeof change>;

const NO_PAYMENT: Record<PaymentRefusal, string> = {
  not_payable: "Een betaling kan alleen op een factuur die de klant heeft.",
  changed: "Er staat nu een ander bedrag open. Kijk of de betaling er al bij staat.",
  nothing_open: "Er staat niets meer open op deze factuur.",
  no_amount: "Geef een bedrag boven nul.",
  wrong_day: "De dag waarop het geld binnenkwam kan niet in de toekomst liggen.",
  too_much: "Dit is meer dan er openstaat. Klopt het toch, boek het dan op de pagina van de factuur.",
  no_note: "Geld terug naar de klant boek je op de pagina van de factuur.",
  too_much_back: "Geld terug naar de klant boek je op de pagina van de factuur.",
};
const NO_CONCEPT = "Dit kan alleen op een concept. Klopt er iets niet aan een factuur die vaststaat, maak dan een creditfactuur.";
const NOT_OPEN = "Er staat niets open op deze factuur.";

function refuse(why: string): never {
  throw new Error(why);
}
/** The typed text, or what to ask for. */
const needed = (text: string | undefined, ask: string): string => text?.trim() || refuse(ask);

/**
 * What the change is and does, looked up now, or an error that says why it cannot. The card and the tool
 * read it with this same function. `rows` stand on the card.
 */
export async function readChange(input: ChangeInput) {
  const [found] = await db
    .select({ invoice: invoices, client: clients.companyName })
    .from(invoices)
    .innerJoin(clients, eq(clients.id, invoices.clientId))
    .where(eq(invoices.id, input.invoiceId));
  if (!found) refuse("Deze factuur bestaat niet (meer).");
  const { invoice, client } = found;
  const name = isDraftNumber(invoice.number) ? `het concept voor ${client}` : `factuur ${invoice.number}`;
  const isDraft = invoice.status === "draft" && !invoice.issuedAt;
  const balance = await balanceOf(invoice.id);
  const isOpen = invoice.status === "sent" && balance.openCents > 0;
  const base = { invoice, client, name };
  const euro = formatEuro;

  switch (input.action) {
    case "add_line": {
      if (!isDraft || invoice.creditsInvoiceId) refuse(NO_CONCEPT);
      const vat = BTW_TARIEVEN.find((rate) => rate.key === VAT[input.vat ?? "21"])!;
      const line = {
        kind: input.kind ?? refuse("Vraag wat voor regel het is: kosten, een vergoeding, een korting of iets anders."),
        description: needed(input.description, "Vraag wat er op de factuur moet staan."),
        amountCents: input.amountCents ?? refuse("Vraag hoeveel het is, zonder btw."),
        vatRateBps: vat.bps,
        vatNote: vat.note,
      };
      const problem = whyNoLine(line);
      if (problem) refuse(problem);
      return { ...base, action: input.action, line, vatLabel: vat.label };
    }
    case "remove_line": {
      if (!isDraft) refuse(NO_CONCEPT);
      const line = (await listInvoiceLines(invoice.id)).find((l) => l.id === input.lineId);
      if (!line) refuse("Deze regel staat niet (meer) op deze factuur. Kijk eerst welke regels erop staan.");
      if (!line.removable) refuse(NOT_REMOVABLE(line.kind));
      return { ...base, action: input.action, line: { ...line, description: withoutChefText(line) } };
    }
    case "payment": {
      const receivedOn = input.date ? mustReadDay(input.date) : amsterdamDayKey(new Date());
      if (invoice.status !== "sent" && invoice.status !== "paid") refuse(NO_PAYMENT.not_payable);
      if (balance.openCents <= 0) refuse(NO_PAYMENT.nothing_open);
      const amountCents = input.amountCents ?? balance.openCents;
      if (amountCents <= 0) refuse(amountCents === 0 ? NO_PAYMENT.no_amount : NO_PAYMENT.no_note);
      if (amountCents > balance.openCents) refuse(NO_PAYMENT.too_much);
      if (receivedOn > amsterdamDayKey(new Date())) refuse(NO_PAYMENT.wrong_day);
      return { ...base, action: input.action, receivedOn, amountCents, openCents: balance.openCents };
    }
    case "undo_payment": {
      const [payment] = input.paymentId
        ? await db.select().from(invoicePayments).where(and(eq(invoicePayments.id, input.paymentId), eq(invoicePayments.invoiceId, invoice.id), isNull(invoicePayments.reversedAt)))
        : [];
      if (!payment) refuse("Deze betaling staat niet (meer) op deze factuur. Kijk eerst welke betalingen erop staan.");
      return { ...base, action: input.action, payment, openCents: balance.openCents };
    }
    case "dispute":
      if (invoice.disputedAt) refuse("Deze factuur staat al in overleg.");
      if (!isOpen) refuse(NOT_OPEN);
      return { ...base, action: input.action, reason: needed(input.reason, "Vraag waar de klant het niet mee eens is.") };
    case "end_dispute":
      if (!invoice.disputedAt) refuse("Deze factuur staat niet in overleg.");
      return { ...base, action: input.action, reason: needed(input.reason, "Vraag wat er is afgesproken.") };
    case "pause_reminders": {
      if (!isOpen) refuse(NOT_OPEN);
      const until = mustReadDay(needed(input.date, "Vraag tot en met welke dag er geen herinneringen uitgaan."));
      if (until < amsterdamDayKey(new Date())) refuse("Kies vandaag of een latere dag.");
      return { ...base, action: input.action, until };
    }
    case "resume_reminders":
      if (!invoice.remindersPausedUntil) refuse("De herinneringen van deze factuur staan niet op pauze.");
      return { ...base, action: input.action, until: null };
    case "void_concept":
      if (!isDraft) refuse(NO_CONCEPT);
      return { ...base, action: input.action, said: `${name} van ${euro(invoice.totalCents)} incl. btw` };
  }
}

const CHANGED = "Er is niets veranderd: deze factuur is intussen veranderd. Kijk opnieuw hoe hij ervoor staat.";

export const invoicesChange = defineTool({
  name: "invoices.change",
  title: "Factuur bijwerken",
  description:
    "Eén ding aan één factuur: een regel erbij of eraf op een concept, een betaling boeken ('Hotel Noord heeft betaald') of terugdraaien, vastleggen dat de klant het er niet mee eens is, herinneringen pauzeren, of een concept weggooien. Zoek de factuur eerst op (invoicing.open). Er gaat niets naar de klant. Aan uren verandert dit niets (hours.correct). Een creditfactuur, of geld terugbetalen, doet iemand op de pagina van de factuur.",
  risk: "financial",
  permission: { resource: "invoices", action: "write" },
  input: change,
  describeAction: ({ action }) => `Factuur bijwerken: ${action}.`,
  run: async (input, { actor }) => {
    const actorUserId = actor.requestedByUserId;
    const now = await readChange(input);
    const { invoice, name } = now;
    const invoiceId = invoice.id;
    const done = (summary: string, undo: UndoStep[] = []) => ({ data: { invoiceId }, summary, undo, ids: [invoiceId] });
    switch (now.action) {
      case "add_line": {
        const res = await addInvoiceLine({ invoiceId, ...now.line, userId: actorUserId });
        if (!res.ok) refuse(res.error);
        return done(`Regel toegevoegd aan ${name}.`, [lineAddedStep(res.lineId, `de regel "${now.line.description}" op ${name}`)]);
      }
      case "remove_line": {
        const res = await deleteInvoiceLine({ lineId: now.line.id, userId: actorUserId });
        if (!res.ok) refuse(res.error);
        return done(`Regel verwijderd van ${name}.${res.freedCost ? " Deze kosten zijn weer vrij en komen op een volgende factuur van deze klant." : ""}`);
      }
      case "payment": {
        const { receivedOn, amountCents, openCents } = now;
        const res = await registerPayment({ invoiceId, amountCents, receivedOn, seenOpenCents: openCents, actorUserId });
        if (!res.ok) refuse(`Er is niets geboekt. ${NO_PAYMENT[res.error]}`);
        return done(res.paid ? `Betaling geboekt. De hele factuur is betaald.` : `Betaling geboekt. Er staat nog ${formatEuro(res.openCents)} open.`, [
          paymentAddedStep(res.paymentId, `de betaling van ${formatEuro(amountCents)} op ${name}`),
        ]);
      }
      case "undo_payment": {
        const res = await reversePayment({ paymentId: now.payment.id, actorUserId });
        if (!res.ok) refuse(res.error === "gone" ? CHANGED : "Er is niets veranderd: van dit geld is al iets terugbetaald. Draai eerst die terugbetaling terug.");
        return done(`Betaling teruggedraaid. Er staat weer ${formatEuro(res.openCents)} open.`);
      }
      case "dispute":
        if (!(await openDispute({ invoiceId, reason: now.reason, actorUserId })).ok) refuse(CHANGED);
        return done("Genoteerd dat de klant het er niet mee eens is. Er gaan geen herinneringen uit tot het overleg klaar is.", [invoiceDisputedStep(invoiceId, `het overleg over ${name}`)]);
      case "end_dispute":
        if (!(await closeDispute({ invoiceId, outcome: now.reason, actorUserId })).ok) refuse(CHANGED);
        return done("Overleg afgesloten. Er kunnen weer herinneringen uitgaan.");
      case "pause_reminders":
      case "resume_reminders":
        if (!(await pauseReminders({ invoiceId, until: now.until, actorUserId })).ok) refuse(CHANGED);
        return done(now.until ? "Tot en met die dag gaan er geen herinneringen uit." : "Er kunnen weer herinneringen uitgaan.", [
          remindersPausedStep({ invoiceId, was: invoice.remindersPausedUntil, now: now.until }, `de pauze van de herinneringen bij ${name}`),
        ]);
      case "void_concept":
        if (!(await voidInvoice({ invoiceId, actorUserId, seenTotalCents: invoice.totalCents, reason: input.reason?.trim() || undefined })).ok) refuse(CHANGED);
        return done("Concept weggegooid. De uren en kosten zijn weer vrij om te factureren.");
    }
  },
});
