/** The cards about invoices and payments. */
import { asTheTool, bellOf, clientMail, type Draft, findClient, type Lines, NoCard, NOTHING_SENT, noUndo, UNDO } from "@/lib/ai/runtime/cards/find";
import { MAX_LINES } from "@/lib/ai/runtime/lines";
import { type ChangeInput, readChange } from "@/lib/ai/tools/acting/invoice-change";
import { invoiceRow, MAX_SENT, NOT_MADE, NOT_SENT, type PrepareInput, readPeriod } from "@/lib/ai/tools/acting/money";
import { type PayoutInput, readPayout } from "@/lib/ai/tools/acting/payouts";
import { CATEGORIE_LABEL } from "@/lib/domain/expense-claims";
import { detailsForIssue, missingToSendAgain, type MissingDetail } from "@/lib/domain/invoice-issue";
import { listInvoiceLines, SOORT_LABEL } from "@/lib/domain/invoice-lines";
import { previewInvoices } from "@/lib/domain/invoice-preview";
import { formatDutchDay } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { isDraftNumber } from "@/lib/invoice-labels";
import { type InvoiceAmount, totalsForRow } from "@/lib/invoice-totals";

const longDay = (day: string | Date) => formatDutchDay(day, { day: "numeric", month: "long", year: "numeric" });
const inclVat = (cents: number) => `${formatEuro(cents)} incl. btw`;
const named = (missing: MissingDetail[], where: MissingDetail["where"]) => missing.filter((m) => m.where === where).map((m) => m.what).join(", ");

export const moneyCards = {
  "invoices.prepare": async (i: PrepareInput): Promise<Draft> => {
    const period = await asTheTool(() => readPeriod(i));
    const all = await previewInvoices({ clientIds: i.clientIds?.length ? [...new Set(i.clientIds)] : null, period });
    const shown = all.slice(0, MAX_LINES);
    if (shown.length === 0) throw new NoCard("Er is in deze periode niets te factureren.");
    const ofUs = named(shown[0]!.missing, "company");
    return {
      title: "Conceptfacturen maken",
      undo: UNDO,
      lines: [["Periode", `${longDay(period.startKey)} tot en met ${longDay(period.endKey)}`]],
      warning: [
        NOTHING_SENT,
        ofUs && `Voor het versturen mist bij onze eigen gegevens nog: ${ofUs}.`,
        all.length > shown.length && `Er zijn er nog ${all.length - shown.length} meer: vraag daarna om de rest.`,
      ]
        .filter(Boolean)
        .join(" "),
      list: {
        field: "clientIds",
        values: shown.map((p) => p.clientId),
        items: shown.map(({ companyName, outcome, hoursCount, totalCents, missing }) => {
          if (outcome !== "created" && outcome !== "extended") return { label: companyName, leftOut: NOT_MADE[outcome] };
          const parts = [
            hoursCount > 0 && `${hoursCount} ${hoursCount === 1 ? "urenregel" : "urenregels"}`,
            inclVat(totalCents),
            outcome === "extended" && "komt bij het concept dat er al staat",
            named(missing, "client") && `mist nog om te versturen: ${named(missing, "client")}`,
          ];
          return { label: `${companyName}: ${parts.filter(Boolean).join(", ")}`, amountCents: totalCents };
        }),
      },
    };
  },
  "invoices.change": async (i: ChangeInput): Promise<Draft> => {
    const now = await asTheTool(() => readChange(i));
    const { invoice, client, name } = now;
    const lines: Lines = [
      ["Factuur", isDraftNumber(invoice.number) ? "Concept" : invoice.number],
      ["Klant", client],
    ];
    const open = (was: number, becomes: number): Lines[number] => ["Staat open", `${formatEuro(was)} wordt ${formatEuro(becomes)}`];
    /** What the concept adds up to with this line on it or off. */
    const total = async (without: string | null, extra: InvoiceAmount[] = []): Promise<Lines[number]> => {
      const left = (await listInvoiceLines(invoice.id)).filter((line) => line.id !== without);
      return ["Totaal incl. btw", `${formatEuro(invoice.totalCents)} wordt ${formatEuro(totalsForRow([...left, ...extra]).totalCents)}`];
    };
    switch (now.action) {
      case "add_line": {
        const { kind, description, amountCents } = now.line;
        return {
          title: "Regel op de factuur zetten",
          undo: UNDO,
          text: description,
          lines: [...lines, ["Soort", SOORT_LABEL[kind]], ["Bedrag zonder btw", formatEuro(amountCents)], ["Btw", now.vatLabel], await total(null, [now.line])],
          warning: `Deze tekst komt op de factuur. ${NOTHING_SENT}`,
        };
      }
      case "remove_line":
        return {
          title: "Regel van de factuur halen",
          undo: noUndo("zet de regel er opnieuw op"),
          lines: [...lines, ["Regel", now.line.description], ["Bedrag zonder btw", formatEuro(now.line.amountCents)], await total(now.line.id)],
          warning: NOTHING_SENT,
        };
      case "payment":
        return {
          title: "Betaling boeken",
          undo: UNDO,
          lines: [...lines, ["Ontvangen", formatEuro(now.amountCents)], ["Op", longDay(now.receivedOn)], open(now.openCents, now.openCents - now.amountCents)],
          warning: `Kijk op de bank of het geld er staat. ${NOTHING_SENT}`,
        };
      case "undo_payment": {
        const { amountCents, receivedOn } = now.payment;
        return {
          title: "Betaling terugdraaien",
          undo: noUndo("boek de betaling opnieuw"),
          lines: [...lines, ["Ontvangen", formatEuro(amountCents)], ["Op", longDay(receivedOn)], open(now.openCents, now.openCents + amountCents)],
          warning: `Er gaat geen geld terug: alleen de boeking vervalt. ${NOTHING_SENT}`,
        };
      }
      case "dispute":
        return {
          title: "Vastleggen dat de klant het er niet mee eens is",
          undo: UNDO,
          text: now.reason,
          lines,
          warning: `Er gaan geen herinneringen uit tot het overleg klaar is. ${NOTHING_SENT}`,
        };
      case "end_dispute":
        return { title: "Overleg over een factuur afsluiten", undo: noUndo("zet hem opnieuw in overleg"), text: now.reason, lines, warning: `Er kunnen weer herinneringen uitgaan. ${NOTHING_SENT}` };
      case "pause_reminders":
      case "resume_reminders":
        return {
          title: now.until ? "Herinneringen pauzeren" : "Herinneringen weer laten gaan",
          undo: UNDO,
          lines: [...lines, ["Geen herinnering tot en met", now.until && longDay(now.until)]],
          warning: NOTHING_SENT,
        };
      case "void_concept":
        return {
          title: "Concept weggooien",
          undo: noUndo("maak het concept opnieuw"),
          lines: [...lines, ["Totaal incl. btw", formatEuro(invoice.totalCents)]],
          warning: `De uren en kosten zijn daarna weer vrij om te factureren. Wat iemand zelf op ${name} typte, is weg.`,
        };
    }
  },
  "payouts.decide": async (i: PayoutInput): Promise<Draft> => {
    const asked = await asTheTool(() => readPayout(i));
    const lines: Lines = [["Chef", asked.chef]];
    const common = { undo: noUndo(), recipients: await bellOf(asked.chefId) };
    const saysNo = { ...common, text: asked.note, warning: "De chef leest deze reden." };
    if (asked.kind === "chef_invoice") {
      lines.push(["Vraagt", inclVat(asked.amountCents)]);
      if (asked.decision === "refuse") return { ...saysNo, title: "Factuur van een chef afwijzen", lines };
      const { invoice, vatCents, netCents, expectedCents, differenceCents, work, alike, waiting, approvedWithoutWork } = asked;
      const { periodFrom, periodTo } = invoice;
      return {
        ...common,
        title: "Factuur van een chef goedkeuren",
        lines: [
          ...lines,
          ["Zonder btw", `${formatEuro(netCents)} (${formatEuro(vatCents)} btw)`],
          ["Periode", periodFrom && periodTo ? `${longDay(periodFrom)} tot en met ${longDay(periodTo)}` : "niet ingevuld"],
          ["Werk dat hiermee betaald is", `${work.length} ${work.length === 1 ? "regel" : "regels"}, samen ${formatEuro(expectedCents)}`],
          ["Kenmerk", invoice.reference],
        ],
        warning: [
          differenceCents < 0 && `De chef vraagt ${formatEuro(-differenceCents)} minder dan het goedgekeurde werk. Al dat werk telt hierna als betaald.`,
          !invoice.hasFile && "Er zit geen bestand bij deze factuur.",
          alike.length > 0 && `Let op: er is nog een factuur van deze chef met hetzelfde kenmerk of dezelfde dagen (${alike.map((a) => formatEuro(a.amountCents)).join(", ")}).`,
          waiting.length > 0 && `Van ${waiting.length} ${waiting.length === 1 ? "dienst" : "diensten"} in deze dagen zijn de uren nog niet goedgekeurd.`,
          approvedWithoutWork > 0 && "Een eerdere factuur is goedgekeurd zonder te zeggen voor welk werk. Kijk of dit werk daar niet al bij zat.",
          "Hiermee is er nog niets betaald.",
        ]
          .filter(Boolean)
          .join(" "),
      };
    }
    if (asked.kind === "claim") {
      lines.push(["Vraagt", formatEuro(asked.amountCents)], ["Voor", CATEGORIE_LABEL[asked.category] ?? asked.category], ["Dienst", asked.client && asked.startsAt && `${longDay(asked.startsAt)} bij ${asked.client}`]);
      if (asked.decision === "refuse") return { ...saysNo, title: "Declaratie afwijzen", lines };
      const { sellCents } = asked;
      return {
        ...common,
        title: "Declaratie goedkeuren",
        lines: [...lines, ["De klant betaalt", sellCents === null ? null : `${formatEuro(sellCents)} zonder btw`]],
        warning: `${sellCents === null ? "De klant betaalt hier niets van: de kosten zijn voor ons." : "Dit komt op de volgende factuur van de klant."} ${asked.hasReceipt ? "Kijk zelf of het bonnetje klopt." : "Er zit geen bonnetje bij deze declaratie."} Hiermee is er nog niets betaald.`,
      };
    }
    lines.push(["Vraagt", asked.amountCents === null ? "geen bedrag ingevuld" : formatEuro(asked.amountCents)]);
    if (asked.decision === "refuse") return { ...saysNo, title: "Vakantiegeld afwijzen", lines };
    return { ...common, title: "Vakantiegeld goedkeuren", lines, warning: "De assistent weet niet hoeveel vakantiegeld de chef heeft opgebouwd. Kijk dat na in de loonadministratie. Hiermee is er nog niets betaald." };
  },
  "invoices.send": async ({ invoiceIds }: { invoiceIds: string[] }): Promise<Draft> => {
    const ids = [...new Set(invoiceIds)];
    let drafts = 0;
    let again: Date | null = null;
    const items = await Promise.all(
      ids.map(async (id) => {
        const invoice = await invoiceRow(id);
        if (!invoice) return { label: "Een factuur", leftOut: NOT_SENT.not_found };
        const { status, totalCents, sentAt, creditsInvoiceId, clientId } = invoice;
        const what = isDraftNumber(invoice.number)
          ? `Concept${creditsInvoiceId ? " van een creditfactuur" : ""}`
          : `${creditsInvoiceId ? "Creditfactuur" : "Factuur"} ${invoice.number}`;
        const client = await findClient(clientId);
        const label = `${what} voor ${client.name}, ${inclVat(totalCents)}`;
        if (status === "paid" || status === "void") return { label, leftOut: NOT_SENT.not_sendable };
        if (sentAt && ids.length > 1) return { label, leftOut: `ging al weg op ${longDay(sentAt)}. Nog een keer versturen gaat één voor één` };
        const missing = invoice.issuedAt ? await missingToSendAgain(invoice) : (await detailsForIssue(invoice)).missing;
        if (missing.length > 0) return { label, leftOut: `er mist nog: ${missing.map((m) => m.what).join(", ")}` };
        const recipients = await clientMail(clientId, client.name, "invoice_sent");
        if (recipients.length === 0) return { label, leftOut: NOT_SENT.no_recipient };
        if (!invoice.issuedAt) drafts++;
        again = sentAt;
        return { label, recipients, amountCents: totalCents };
      }),
    );
    return {
      title: ids.length === 1 ? "Factuur versturen" : "Facturen versturen",
      undo: noUndo("maak een creditfactuur"),
      warning:
        [
          drafts > 0 && "Een concept krijgt nu zijn nummer en de datum van vandaag. Daarna verandert er niets meer aan.",
          again && `De klant kreeg deze factuur al op ${longDay(again)} en krijgt hem nu nog een keer.`,
        ]
          .filter(Boolean)
          .join(" ") || undefined,
      list: { field: "invoiceIds", values: ids, items, max: MAX_SENT },
    };
  },
};
