/**
 * The lines of a draft invoice, and what they add up to.
 *
 * Hours, surcharges, corrections and passed-on costs come onto an invoice when it is made
 * (`invoicing.ts`). Here a person adds what is not a worked hour: a no-show fee, travel costs,
 * materials, a discount. The order number of the client is filled in here too.
 *
 * TWO RULES HOLD THIS TOGETHER.
 *
 * 1. Draft only. Every change locks the invoice first, so a line cannot land on an invoice that
 *    somebody issues at that moment. An issued invoice is a document: it stays as it is.
 *
 * 2. Totals are derived, never accumulated. `recomputeInvoiceTotals` adds up all lines again, in
 *    the transaction of the change, and is the only one that writes them.
 *
 * BTW is per line: catering mixes 21% on service with 9% on food.
 */
import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { chefExpenseClaims, invoiceLines, invoices } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { totalsForRow, type VatNote } from "@/lib/invoice-totals";

export type InvoiceLineKind = "hours" | "surcharge" | "expense" | "fee" | "discount" | "other";

/** Kinds a human may add by hand. `hours` and `surcharge` are generated, never typed. */
export const HANDMATIGE_SOORTEN: InvoiceLineKind[] = ["expense", "fee", "discount", "other"];

export const SOORT_LABEL: Record<InvoiceLineKind, string> = {
  hours: "gewerkte uren",
  surcharge: "toeslag",
  expense: "doorbelaste kosten",
  fee: "vergoeding",
  discount: "korting",
  other: "overig",
};

/** The VAT rates that occur in this business. An invoice has to say why there is no VAT, so 0% is two choices. */
export const BTW_TARIEVEN: { key: string; bps: number; note: VatNote | null; label: string }[] = [
  { key: "2100", bps: 2100, note: null, label: "21% (standaard)" },
  { key: "900", bps: 900, note: null, label: "9% (voedsel)" },
  { key: "reverse_charged", bps: 0, note: "reverse_charged", label: "0%, btw verlegd" },
  { key: "exempt", bps: 0, note: "exempt", label: "0%, vrijgesteld" },
];

export type LijnResultaat = { ok: true; lineId: string } | { ok: false; error: string };
export type MutatieResultaat = { ok: true } | { ok: false; error: string };
export type InvoiceRowTotals = ReturnType<typeof totalsForRow>;

const NIET_CONCEPT =
  "Er is niets veranderd: deze factuur is geen concept meer. Klopt er iets niet, maak dan een creditfactuur.";
const VAN_CREDIT =
  "Er is niets veranderd: op een creditfactuur staan alleen regels van de factuur die hij terugneemt. Annuleer dit concept en maak een nieuw als er iets niet klopt.";

/** Somebody may still change this invoice. */
export const isOpenDraft = and(eq(invoices.status, "draft"), isNull(invoices.issuedAt));

/** Keeps the invoice for this transaction, or says why its lines cannot change (any more). */
async function lockDraft(invoiceId: string, tx: TxConn): Promise<string | null> {
  const [invoice] = await tx
    .select({ status: invoices.status, issuedAt: invoices.issuedAt, creditsInvoiceId: invoices.creditsInvoiceId })
    .from(invoices)
    .where(eq(invoices.id, invoiceId))
    .for("update");
  if (!invoice) return "Deze factuur bestaat niet.";
  if (invoice.status !== "draft" || invoice.issuedAt) return NIET_CONCEPT;
  return invoice.creditsInvoiceId ? VAN_CREDIT : null;
}

/**
 * Lets go of what these lines bill, so it can be billed again. The lines stay: the invoice they are on
 * still shows them.
 */
export async function releaseLines(which: SQL, tx: TxConn): Promise<void> {
  const released = await tx.update(invoiceLines).set({ releasedAt: new Date() }).where(which).returning({ id: invoiceLines.id });
  await tx
    .update(chefExpenseClaims)
    .set({ invoiceLineId: null, updatedAt: new Date() })
    .where(inArray(chefExpenseClaims.invoiceLineId, released.map((line) => line.id)));
}

/**
 * Adds up all lines and writes subtotal, BTW and total on the invoice. Running it again changes
 * nothing, and it leaves an invoice that is no longer a draft alone.
 */
export async function recomputeInvoiceTotals(
  invoiceId: string,
  tx: TxConn,
): Promise<{ ok: true; totals: InvoiceRowTotals } | { ok: false; error: string }> {
  const lines = await tx
    .select({ amountCents: invoiceLines.amountCents, vatRateBps: invoiceLines.vatRateBps, vatNote: invoiceLines.vatNote })
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, invoiceId));
  const totals = totalsForRow(lines);
  const written = await tx
    .update(invoices)
    .set({ ...totals, updatedAt: new Date() })
    .where(and(eq(invoices.id, invoiceId), isOpenDraft))
    .returning({ id: invoices.id });
  return written.length > 0 ? { ok: true, totals } : { ok: false, error: NIET_CONCEPT };
}

type NewLine = { kind: InvoiceLineKind; description: string; amountCents: number; vatRateBps: number; vatNote: VatNote | null };

/** What is wrong with a line that somebody typed, or null. Pure. */
export function whyNoLine({ kind, description, amountCents, vatRateBps, vatNote }: NewLine): string | null {
  if (!HANDMATIGE_SOORTEN.includes(kind)) return "Kies een soort uit de lijst.";
  if (!description.trim()) return "Geef de regel een omschrijving.";
  if (!Number.isInteger(amountCents) || amountCents === 0) return "Vul een bedrag in dat niet nul is.";
  // A discount is the only kind that may be negative — anything else going below zero is a
  // typo, and a negative fee quietly reduces an invoice nobody meant to reduce.
  if (amountCents < 0 && kind !== "discount") return "Een negatief bedrag hoort bij een korting. Kies 'korting' als soort.";
  if (amountCents > 0 && kind === "discount") return "Een korting is een negatief bedrag.";
  if (BTW_TARIEVEN.some((t) => t.bps === vatRateBps && t.note === vatNote)) return null;
  return vatRateBps === 0 ? "Kies waarom er geen btw is: verlegd of vrijgesteld." : "Onbekend btw-tarief.";
}

export async function addInvoiceLine(args: {
  invoiceId: string;
  kind: InvoiceLineKind;
  description: string;
  amountCents: number;
  vatRateBps?: number;
  /** Needed with a rate of 0: why there is no VAT. */
  vatNote?: VatNote | null;
  userId: string;
}): Promise<LijnResultaat> {
  const { invoiceId, kind, amountCents, vatRateBps = 2100, vatNote = null, userId } = args;
  const description = args.description.trim();
  const problem = whyNoLine({ kind, description, amountCents, vatRateBps, vatNote });
  if (problem) return { ok: false, error: problem };

  const line = { invoiceId, kind, amountCents, vatRateBps, vatNote };
  const stamp = await stampFromRequest({ userId, action: "invoices.line_added", resource: "invoice_lines", after: line });
  return withTx(async (tx) => {
    const refused = await lockDraft(invoiceId, tx);
    if (refused) return { ok: false as const, error: refused };
    const [added] = await tx
      .insert(invoiceLines)
      .values({ ...line, description, createdBy: userId })
      .returning({ id: invoiceLines.id });
    await recomputeInvoiceTotals(invoiceId, tx);
    await recordAuditCore({ ...stamp, resourceId: added!.id }, tx);
    return { ok: true as const, lineId: added!.id };
  });
}

/** Room for the order number of a client. */
export const MAX_ORDER_NUMBER = 60;

/** The order number of the client on a draft. Empty takes it off, and then it stays off. */
export async function setOrderNumber(args: { invoiceId: string; typed: string; userId: string }): Promise<MutatieResultaat> {
  const { invoiceId, userId } = args;
  const clientReference = args.typed.replace(/\s+/g, " ").trim();
  if (clientReference.length > MAX_ORDER_NUMBER) {
    return { ok: false, error: `Dit ordernummer is te lang. Het mag hooguit ${MAX_ORDER_NUMBER} tekens zijn.` };
  }
  const stamp = await stampFromRequest({
    userId,
    action: "invoices.order_number_set",
    resource: "invoices",
    resourceId: invoiceId,
    after: { clientReference },
  });
  return withTx(async (tx) => {
    const refused = await lockDraft(invoiceId, tx);
    if (refused) return { ok: false as const, error: refused };
    await tx
      .update(invoices)
      // Empty text is a number that somebody took off, null one that was never there. Hours that are
      // added later fill in only the second.
      .set({ clientReference: clientReference || sql`left(${invoices.clientReference}, 0)`, updatedAt: new Date() })
      .where(eq(invoices.id, invoiceId));
    await recordAuditCore(stamp, tx);
    return { ok: true as const };
  });
}

/** Lines that follow from other records are taken off there, not here. */
const mayRemove = (line: Pick<typeof invoiceLines.$inferSelect, "kind" | "correctionId" | "creditsLineId">) =>
  HANDMATIGE_SOORTEN.includes(line.kind) && !line.correctionId && !line.creditsLineId;

export const NOT_REMOVABLE = (kind: InvoiceLineKind): string =>
  kind === "hours"
    ? "Een urenregel verwijder je niet hier. Corrigeer de urenregistratie."
    : "Deze regel hoort bij de uren en kun je hier niet verwijderen.";

/**
 * Takes a line off a draft. A cost that was passed on is free again after it and comes back on the
 * next invoice: `freedCost` says so.
 */
export async function deleteInvoiceLine(args: {
  lineId: string;
  userId: string;
}): Promise<{ ok: true; freedCost: boolean } | { ok: false; error: string }> {
  const { lineId, userId } = args;
  const stamp = await stampFromRequest({
    userId,
    action: "invoices.line_removed",
    resource: "invoice_lines",
    resourceId: lineId,
  });
  return withTx(async (tx) => {
    const [line] = await tx.select().from(invoiceLines).where(eq(invoiceLines.id, lineId));
    if (!line) return { ok: false as const, error: "Deze regel bestaat niet (meer)." };
    const refused = await lockDraft(line.invoiceId, tx);
    if (refused) return { ok: false as const, error: refused };
    if (!mayRemove(line)) {
      return { ok: false as const, error: NOT_REMOVABLE(line.kind) };
    }

    const [cost] = await tx
      .select({ id: chefExpenseClaims.id })
      .from(chefExpenseClaims)
      .where(eq(chefExpenseClaims.invoiceLineId, lineId));
    // The database takes the line off the claim itself.
    const gone = await tx.delete(invoiceLines).where(eq(invoiceLines.id, lineId)).returning({ id: invoiceLines.id });
    if (gone.length === 0) return { ok: false as const, error: "Deze regel bestaat niet (meer)." };
    await recomputeInvoiceTotals(line.invoiceId, tx);
    const { invoiceId, kind, amountCents, vatRateBps, vatNote } = line;
    await recordAuditCore({ ...stamp, before: { invoiceId, kind, amountCents, vatRateBps, vatNote } }, tx);
    return { ok: true as const, freedCost: Boolean(cost) };
  });
}

export type FactuurRegel = {
  id: string;
  kind: InvoiceLineKind;
  soortLabel: string;
  description: string;
  /** The day of the shift, midnight UTC. */
  shiftDate: Date | null;
  /** For hours and surcharges: the minutes, and the rate per hour the client pays for the hours. */
  workedMinutes: number | null;
  rateCents: number | null;
  amountCents: number;
  vatRateBps: number;
  vatNote: VatNote | null;
  handmatig: boolean;
  /** On a draft: a person may take this line off. */
  removable: boolean;
};

/**
 * All lines of one invoice in the order everybody sees them: the hours by day, each with its
 * surcharges under it, then corrections, then the rest.
 */
export async function listInvoiceLines(invoiceId: string, conn: typeof db | TxConn = db): Promise<FactuurRegel[]> {
  const rows = await conn
    .select({
      id: invoiceLines.id,
      kind: invoiceLines.kind,
      description: invoiceLines.description,
      shiftDate: invoiceLines.shiftDate,
      workedMinutes: invoiceLines.workedMinutes,
      rateCents: invoiceLines.rateCents,
      amountCents: invoiceLines.amountCents,
      vatRateBps: invoiceLines.vatRateBps,
      vatNote: invoiceLines.vatNote,
      createdBy: invoiceLines.createdBy,
      correctionId: invoiceLines.correctionId,
      creditsLineId: invoiceLines.creditsLineId,
    })
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, invoiceId))
    .orderBy(
      sql`case when ${invoiceLines.kind} in ('hours', 'surcharge') then 0 when ${invoiceLines.correctionId} is not null then 1 else 2 end`,
      invoiceLines.shiftDate,
      invoiceLines.chefName,
      invoiceLines.shiftHoursId,
      sql`case when ${invoiceLines.kind} = 'hours' then 0 else 1 end`,
      invoiceLines.createdAt,
      invoiceLines.description,
      invoiceLines.id,
    );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    soortLabel: SOORT_LABEL[r.kind] ?? r.kind,
    description: r.description,
    shiftDate: r.shiftDate,
    workedMinutes: r.workedMinutes,
    rateCents: r.rateCents,
    amountCents: r.amountCents,
    vatRateBps: r.vatRateBps,
    vatNote: r.vatNote,
    handmatig: r.createdBy != null,
    removable: mayRemove(r),
  }));
}
