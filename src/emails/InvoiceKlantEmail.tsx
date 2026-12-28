import { Heading, Hr, Section, Text } from "@react-email/components";
import * as React from "react";

import type { InvoiceFact, InvoiceView } from "@/lib/invoice-view";

import { EmailLayout, styles } from "./_layout";

/**
 * Sent to the klant when an invoice is issued, with the invoice itself as a PDF. Every text and
 * amount of the invoice comes from `invoiceView`, so the mail says the same as the page and the PDF:
 * change those there. Only the sentences around it are written here.
 */
export function InvoiceKlantEmail({
  view,
  invoiceUrl,
}: {
  view: InvoiceView;
  invoiceUrl?: string;
}): React.ReactElement {
  return (
    <EmailLayout preview={`${view.heading} van Chef & Serve: ${view.total.value}`}>
      <Heading as="h1" style={styles.h1}>
        {view.heading}
      </Heading>
      <Text style={styles.lead}>Hallo,</Text>
      <Text style={styles.para}>
        Hierbij {view.isCredit ? "de creditfactuur" : "de factuur"} voor {view.billTo.name}. Je vindt hem als PDF
        bij deze mail. Hieronder staat wat erop staat.
      </Text>

      <Section style={box}>
        <Facts facts={view.facts} />
      </Section>

      <Section style={{ margin: "8px 0" }}>
        <table role="presentation" width="100%" cellPadding={0} cellSpacing={0}>
          <tbody>
            {view.lines.map((line) => (
              <tr key={line.id}>
                <td style={{ ...cell, paddingRight: "12px" }}>
                  {line.what}
                  {[line.detail, line.vat].filter(Boolean).map((text) => (
                    <div key={text} style={{ fontSize: "12px", color: "#666" }}>{text}</div>
                  ))}
                </td>
                <td style={amount}>{line.amount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Hr style={{ borderColor: "#eee", margin: "16px 0" }} />

      <table role="presentation" width="100%" cellPadding={0} cellSpacing={0}>
        <tbody>
          {view.totals.map((row) => (
            <tr key={row.label}>
              <td style={{ ...cell, color: "#666" }}>{row.label}</td>
              <td style={amount}>{row.value}</td>
            </tr>
          ))}
          <tr>
            <td style={{ ...cell, fontWeight: 600 }}>{view.total.label}</td>
            <td style={{ ...amount, fontWeight: 600 }}>{view.total.value}</td>
          </tr>
        </tbody>
      </table>

      {view.payment.length > 0 ? (
        <Section style={box}>
          <Facts facts={view.payment} />
        </Section>
      ) : null}
      {view.note ? <Text style={styles.para}>{view.note}</Text> : null}

      {invoiceUrl && (
        <Section style={{ textAlign: "center", margin: "28px 0 8px" }}>
          <a href={invoiceUrl} style={styles.button}>
            Bekijk in je portaal
          </a>
        </Section>
      )}

      {view.seller ? (
        <Text style={styles.small}>{[view.seller.name, ...view.seller.lines].join(" · ")}</Text>
      ) : null}
      <Text style={styles.small}>
        Vragen over deze factuur? Mail of bel het kantoor — we helpen je graag.
      </Text>
    </EmailLayout>
  );
}

function Facts({ facts }: { facts: InvoiceFact[] }) {
  return facts.map((fact) => (
    <Text key={fact.label} style={styles.detailRow}>
      <span style={styles.detailLabel}>{fact.label}</span> {fact.value}
    </Text>
  ));
}

const box: React.CSSProperties = { margin: "24px 0", padding: "16px 20px", backgroundColor: "#F7F8FA", borderRadius: "6px" };
const cell: React.CSSProperties = { ...styles.detailRow, padding: "4px 0", textAlign: "left", verticalAlign: "top" };
const amount: React.CSSProperties = { ...cell, textAlign: "right", whiteSpace: "nowrap" };
