/**
 * The invoice as a PDF.
 *
 * The file is made once, from the rows of the issued invoice, and kept. From then on everybody gets
 * that file, also after somebody changes how an invoice looks. A draft is made new every time, says
 * CONCEPT and is never kept.
 *
 *   const pdf = await invoicePdf(invoiceId); // { bytes, filename, … }, or null when there is none
 *
 * React-PDF is heavy: load this module only when there is a file to give.
 */
import { Document, Page, renderToBuffer, StyleSheet, Text, View, type TextProps } from "@react-pdf/renderer";
import { and, eq, isNull } from "drizzle-orm";

import { BG, BURGUNDY, LIGHT, MUTED, pdfStyle } from "@/lib/ai/reports/style";
import { db } from "@/lib/db/client";
import { errorLog, invoices } from "@/lib/db/schema";
import { viewOfInvoice } from "@/lib/domain/invoice-issue";
import { LINE_COLUMNS, type InvoiceFact, type InvoiceView } from "@/lib/invoice-view";
import { getObjectBytes, invoicePdfKey, putObject, r2IsConfigured } from "@/lib/r2";

const s = {
  ...pdfStyle,
  ...StyleSheet.create({
    top: { flexDirection: "row", justifyContent: "space-between", borderBottom: `2 solid ${BURGUNDY}`, paddingBottom: 12 },
    party: { width: 250 },
    partyLine: { marginBottom: 3 },
    name: { fontFamily: "Helvetica-Bold" },
    label: { fontSize: 8, color: MUTED, marginBottom: 2 },
    middle: { flexDirection: "row", justifyContent: "space-between", marginTop: 18 },
    fact: { flexDirection: "row", marginBottom: 2 },
    factLabel: { width: 100, color: MUTED },
    factValue: { flex: 1 },
    what: { flex: 1, paddingRight: 8 },
    date: { width: 90 },
    hours: { width: 38, textAlign: "right" },
    price: { width: 88, textAlign: "right" },
    amount: { width: 72, textAlign: "right" },
    totals: { marginTop: 10, marginLeft: "auto", width: 290 },
    totalRow: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 2 },
    grandTotal: { borderTop: `1 solid ${LIGHT}`, marginTop: 4, paddingTop: 5, fontSize: 12, fontFamily: "Helvetica-Bold" },
    payment: { marginTop: 22, padding: 12, backgroundColor: BG, borderLeft: `3 solid ${BURGUNDY}` },
    paymentLabel: { width: 130, color: MUTED },
    us: { flex: 1, paddingRight: 12 },
    /** Filled in after the layout, so it cannot ask for its own room. */
    pages: { width: 170, textAlign: "right" },
    draft: { position: "absolute", top: 360, left: 0, right: 0, textAlign: "center", fontSize: 96, letterSpacing: 6, color: BURGUNDY, opacity: 0.12, transform: "rotate(-35deg)", fontFamily: "Helvetica-Bold" },
  }),
};

/** Letters the fonts of a PDF do not have, and what comes in their place. */
const OTHER_LETTERS: Record<string, string> = { ı: "i", İ: "I", ł: "l", Ł: "L", đ: "d", Đ: "D", ħ: "h", Ħ: "H", ŧ: "t", Ŧ: "T", "→": ">", "\u2010": "-", "\u2011": "-", "\u2212": "-", "\t": " ", "\u00a0": " ", "\u202f": " " };
/** Signs that show nothing, such as the ones that come along with a text that is pasted. */
const UNSEEN = /[\u00ad\u200b-\u200f\u2060\ufeff]/g;
const IN_FONT = /[\n\u0020-\u007e\u00a1-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/;

/**
 * Text the built-in fonts can show. They only know the letters of Western Europe: "Yıldız" becomes
 * "Yildiz", and not a row of strange signs. An address keeps its lines.
 */
export function pdfText(text: string): string {
  return [...text.normalize("NFC").replace(/\r\n?/g, "\n").replace(UNSEEN, "")]
    .map((sign) => {
      if (IN_FONT.test(sign)) return sign;
      const plain = OTHER_LETTERS[sign] ?? sign.normalize("NFD").replace(/\p{M}/gu, "");
      return [...plain].every((letter) => IN_FONT.test(letter)) ? plain : "?";
    })
    .join("");
}

/** How wide a sign of these fonts is at most, in parts of the letter size. */
const widthOf = (sign: string) => (/[MWmw@%‰…—™©®ÆŒæœ¼½¾]/.test(sign) ? 1.02 : /[A-ZÀ-Þ&]/.test(sign) ? 0.79 : 0.62);

/**
 * Text that somebody typed. The library puts a hyphen where it cuts a word, and prints a number that
 * does not fit past the edge of its column: both make another order number of it. Here a word wider
 * than `room` (the column, in parts of the letter size) goes on, on the next line, with nothing added.
 */
function Words({ text, style, room = 25 }: { text: string; style: TextProps["style"]; room?: number }) {
  let used = 0;
  const inPieces = [...pdfText(text)].map((sign) => {
    used = /\s/.test(sign) ? 0 : used + widthOf(sign);
    if (used <= room) return sign;
    used = widthOf(sign);
    return `\n${sign}`;
  });
  return <Text style={style} hyphenationCallback={(word) => [word]}>{inPieces.join("")}</Text>;
}

function Facts({ facts, label, room }: { facts: InvoiceFact[]; label: (typeof s)["factLabel" | "paymentLabel"]; room: number }) {
  return facts.map((fact) => (
    <View key={fact.label} style={s.fact}>
      <Text style={label}>{pdfText(fact.label)}</Text>
      <Words text={fact.value} style={s.factValue} room={room} />
    </View>
  ));
}

function Party({ party }: { party: { name: string; lines: string[] } }) {
  return (
    <View style={s.party}>
      <Words text={party.name} style={[s.partyLine, s.name]} />
      {party.lines.map((line) => (
        <Words key={line} text={line} style={s.partyLine} />
      ))}
    </View>
  );
}

/** Draws the view, nothing else. `madeAt` stands in the file: the same invoice gives the same bytes. */
export function InvoiceDocument({ view, madeAt }: { view: InvoiceView; madeAt: Date }) {
  const { seller, billTo } = view;
  const columns = Object.keys(LINE_COLUMNS) as (keyof typeof LINE_COLUMNS)[];
  return (
    <Document title={pdfText(view.heading)} author={pdfText(seller?.name ?? "Chef & Serve")} language="nl" creationDate={madeAt}>
      <Page size="A4" style={s.page}>
        {view.isDraft ? <Text style={s.draft} fixed>CONCEPT</Text> : null}
        <View style={s.top}>
          <View>
            <Text style={s.brand}>Chef &amp; Serve</Text>
            <Text style={s.title}>{pdfText(view.heading)}</Text>
          </View>
          {seller ? <Party party={seller} /> : null}
        </View>

        <View style={s.middle}>
          <View>
            <Text style={s.label}>Gefactureerd aan</Text>
            <Party party={billTo} />
          </View>
          <View style={{ width: 250 }}>
            <Facts facts={view.facts} label={s.factLabel} room={15} />
          </View>
        </View>

        <View style={s.section}>
          <View style={s.thead} fixed>
            {columns.map((column) => (
              <Text key={column} style={[s.th, s[column]]}>{LINE_COLUMNS[column]}</Text>
            ))}
          </View>
          {view.lines.map((line) => (
            <View key={line.id} style={s.tr} wrap={false}>
              {columns.map((column) => (
                <Words
                  key={column}
                  text={column === "what" && line.vat ? `${line.what} (${line.vat})` : line[column]}
                  style={[s.td, s[column]]}
                />
              ))}
            </View>
          ))}
        </View>

        <View style={s.totals} wrap={false}>
          {view.totals.map((row) => (
            <View key={row.label} style={s.totalRow}>
              <Text>{pdfText(row.label)}</Text>
              <Text>{pdfText(row.value)}</Text>
            </View>
          ))}
          <View style={[s.totalRow, s.grandTotal]}>
            <Text>{pdfText(view.total.label)}</Text>
            <Text>{pdfText(view.total.value)}</Text>
          </View>
        </View>

        {view.payment.length > 0 || view.note ? (
          <View style={s.payment} wrap={false}>
            <Facts facts={view.payment} label={s.paymentLabel} room={36} />
            {view.note ? <Text>{pdfText(view.note)}</Text> : null}
          </View>
        ) : null}

        <View style={s.footer} fixed>
          <Text style={s.us}>{pdfText([seller?.name, ...(seller?.lines ?? []).filter((line) => line.includes("-nummer "))].filter(Boolean).join(" · "))}</Text>
          <Text style={s.pages} render={({ pageNumber, totalPages }) => `${pdfText(view.heading)} · pagina ${pageNumber} van ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}

export type InvoicePdf = { bytes: Uint8Array; filename: string };

/**
 * The file of this invoice. Null when there is none: a cancelled draft, or an invoice from before our
 * own details were kept on it. Sending such an invoice once more fills them in.
 */
export async function invoicePdf(invoiceId: string): Promise<InvoicePdf | null> {
  const [invoice] = await db.select().from(invoices).where(eq(invoices.id, invoiceId));
  if (!invoice || invoice.status === "void") return null;
  const isDraft = invoice.status === "draft" && !invoice.issuedAt;
  if (!isDraft && !invoice.seller) return null;

  const kind = invoice.creditsInvoiceId ? "creditfactuur" : "factuur";
  const filename = `${kind}-${isDraft ? "concept" : invoice.number.replace(/[^\w-]/g, "_")}.pdf`;
  if (invoice.pdfR2Key && !isDraft) {
    try {
      return { filename, bytes: await getObjectBytes(invoice.pdfR2Key) };
    } catch (error) {
      await logStorage("Het bewaarde PDF van een factuur is niet te lezen, er is een nieuw gemaakt", invoice.id, error);
    }
  }
  const view = await viewOfInvoice(invoice);
  const bytes = new Uint8Array(await renderToBuffer(<InvoiceDocument view={view} madeAt={invoice.issuedAt ?? invoice.issueDate} />));
  if (!isDraft && !invoice.pdfR2Key && r2IsConfigured()) {
    try {
      const key = invoicePdfKey(invoice.id, invoice.number);
      await putObject(key, Buffer.from(bytes), "application/pdf");
      await db.update(invoices).set({ pdfR2Key: key }).where(and(eq(invoices.id, invoice.id), isNull(invoices.pdfR2Key)));
    } catch (error) {
      await logStorage("Het PDF van een factuur is niet bewaard. Bij de volgende keer openen wordt het opnieuw geprobeerd", invoice.id, error);
    }
  }
  return { filename, bytes };
}

/** Somebody waits for the file, so a storage that is down is written down and does not stop it. */
async function logStorage(message: string, invoiceId: string, error: unknown): Promise<void> {
  const reason = error instanceof Error ? error.message : "unknown";
  console.error(`[invoice-pdf] ${message}:`, reason);
  await db
    .insert(errorLog)
    .values({ message, severity: "warning", context: { invoiceId, reason } })
    .catch(() => {});
}
