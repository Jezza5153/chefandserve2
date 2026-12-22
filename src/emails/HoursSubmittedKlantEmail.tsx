import { Heading, Link, Section, Text } from "@react-email/components";
import * as React from "react";

import { formatShiftDay } from "@/lib/hours-labels";

import { EmailLayout, styles } from "./_layout";

/**
 * Sent to the client contact when a chef has submitted their hours for a
 * shift. The client reviews and either signs off or rejects with a note.
 */
export function HoursSubmittedKlantEmail({
  recipientName,
  chefName,
  shiftDate,
  scheduledStart,
  scheduledEnd,
  actualStart,
  actualEnd,
  breakMinutes,
  workedHoursLabel,
  amountExVatEur,
  signUrl,
}: {
  recipientName: string;
  chefName: string;
  shiftDate: Date | string;
  scheduledStart: string;
  scheduledEnd: string;
  actualStart: string;
  actualEnd: string;
  breakMinutes: number;
  workedHoursLabel: string;
  /** Hours times the client rate; null while that rate is not filled in. */
  amountExVatEur: number | null;
  signUrl: string;
}): React.ReactElement {
  const firstName = recipientName.split(" ")[0] || "daar";
  const dateLabel = formatShiftDay(shiftDate);
  const amountLabel =
    amountExVatEur === null
      ? "Nog niet bekend"
      : `€${amountExVatEur.toFixed(2).replace(".", ",")}`;

  return (
    <EmailLayout
      preview={`Uren te ondertekenen — ${chefName} op ${dateLabel}`}
    >
      <Heading as="h1" style={styles.h1}>
        Uren staan klaar om te bevestigen
      </Heading>
      <Text style={styles.lead}>Hallo {firstName},</Text>
      <Text style={styles.para}>
        {chefName} heeft de uren voor {dateLabel} ingediend. Controleer de
        tijden en bevestig ze in het portaal.
      </Text>

      <Section
        style={{
          margin: "24px 0",
          padding: "16px",
          backgroundColor: "#F7F8FA",
          borderRadius: "6px",
        }}
      >
        <Text style={styles.detailRow}>
          <span style={styles.detailLabel}>Gepland</span> {scheduledStart} tot{" "}
          {scheduledEnd}
        </Text>
        <Text style={styles.detailRow}>
          <span style={styles.detailLabel}>Ingediend</span> {actualStart} tot{" "}
          {actualEnd}
        </Text>
        <Text style={styles.detailRow}>
          <span style={styles.detailLabel}>Pauze</span> {breakMinutes} minuten
        </Text>
        <Text style={styles.detailRow}>
          <span style={styles.detailLabel}>Totaal</span> {workedHoursLabel}
        </Text>
        <Text style={styles.detailRow}>
          <span style={styles.detailLabel}>Bedrag excl. btw</span> {amountLabel}
        </Text>
      </Section>

      <Text style={styles.para}>
        Klopt alles? Dan kunt u de uren direct tekenen. Klopt er iets niet? Zet
        ze dan terug met een korte opmerking.
      </Text>

      <Section style={{ textAlign: "center", margin: "32px 0" }}>
        <Link href={signUrl} style={styles.button}>
          Uren controleren
        </Link>
      </Section>

      <Text style={styles.small}>
        Werkt de knop niet? Plak deze link in je browser:
        <br />
        <Link
          href={signUrl}
          style={{ color: styles.burgundy, wordBreak: "break-all" }}
        >
          {signUrl}
        </Link>
      </Text>
    </EmailLayout>
  );
}
