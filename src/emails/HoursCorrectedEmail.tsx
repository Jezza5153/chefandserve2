import { Button, Heading, Section, Text } from "@react-email/components";
import * as React from "react";

import { formatDutchTime } from "@/lib/dutch-time";
import { formatEuro, formatWorkedMinutes } from "@/lib/hours-labels";

import { EmailLayout, styles } from "./_layout";

type Figures = {
  startedAt: Date;
  endedAt: Date;
  breakMinutes: number;
  workedMinutes: number;
  /** What this reader earns or pays, surcharges included. Never the amount of the other side. */
  amountCents: number;
};

const worked = (f: Figures) =>
  f.workedMinutes === 0
    ? "geen uren"
    : `${formatDutchTime(f.startedAt)} tot ${formatDutchTime(f.endedAt)}, pauze ${f.breakMinutes} min, samen ${formatWorkedMinutes(f.workedMinutes)}`;

/** To the chef or to the client when the office corrected hours that were approved before. */
export function HoursCorrectedEmail({
  reader,
  recipientName,
  otherName,
  shiftDay,
  was,
  now,
  pageUrl,
}: {
  reader: "chef" | "client";
  recipientName: string;
  /** The client for a chef, the chef for a client. */
  otherName: string;
  shiftDay: string;
  was: Figures;
  now: Figures;
  pageUrl: string;
}): React.ReactElement {
  const forChef = reader === "chef";
  return (
    <EmailLayout preview={`Uren van ${shiftDay} gecorrigeerd`}>
      <Heading as="h1" style={styles.h1}>
        {forChef ? "Je uren zijn gecorrigeerd" : "Uren gecorrigeerd"}
      </Heading>
      <Text style={styles.lead}>{forChef ? `Hoi ${recipientName.split(" ")[0]},` : `Beste ${recipientName},`}</Text>
      <Text style={styles.para}>
        {forChef
          ? `We hebben je uren gecorrigeerd van je dienst bij ${otherName} op ${shiftDay}.`
          : `We hebben de uren gecorrigeerd van ${otherName} op ${shiftDay}.`}
      </Text>

      <Section style={{ margin: "24px 0", padding: "16px", backgroundColor: "#F7F8FA", borderRadius: "6px" }}>
        <Text style={styles.detailRow}>
          <span style={styles.detailLabel}>Gewerkt</span> {worked(now)}
        </Text>
        <Text style={styles.detailRow}>
          <span style={styles.detailLabel}>Dat was</span> {worked(was)}
        </Text>
        <Text style={styles.detailRow}>
          <span style={styles.detailLabel}>{forChef ? "Vergoeding" : "Bedrag, excl. btw"}</span>{" "}
          {formatEuro(now.amountCents)}
          {now.amountCents === was.amountCents ? "" : ` (was ${formatEuro(was.amountCents)})`}
        </Text>
      </Section>

      <Text style={styles.para}>
        {forChef
          ? "Hoe je geld er nu voor staat, zie je in het portaal bij Geld."
          : now.amountCents === was.amountCents
            ? "Voor je factuur verandert er niets."
            : "Staan deze uren al op een factuur? Dan verwerken we het verschil op de volgende."}{" "}
        Klopt het niet? Bel of mail ons.
      </Text>
      <Button href={pageUrl} style={styles.button}>
        Bekijk de uren
      </Button>
    </EmailLayout>
  );
}
