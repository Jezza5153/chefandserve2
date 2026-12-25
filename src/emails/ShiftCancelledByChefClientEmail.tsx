import { Heading, Link, Section, Text } from "@react-email/components";
import * as React from "react";

import { COMPANY_RULES } from "@/lib/company-rules";

import { EmailLayout, styles } from "./_layout";

/**
 * Sent to klant when a chef cancels an accepted/confirmed placement.
 * The office gets its own mail — this one is to the klant so they're not
 * surprised. No reason in it: why a chef cannot work (often illness) is
 * between the chef and the office.
 */
export function ShiftCancelledByChefClientEmail({
  clientContactName,
  companyName,
  chefName,
  shiftWhen,
  hoursUntilShift,
  hubUrl,
}: {
  clientContactName?: string | null;
  companyName: string;
  chefName: string;
  shiftWhen: string;
  hoursUntilShift: number;
  hubUrl?: string;
}) {
  const greeting = clientContactName
    ? `Hallo ${clientContactName.split(" ")[0]},`
    : `Hallo ${companyName},`;
  return (
    <EmailLayout preview={`Annulering: ${chefName} op ${shiftWhen}`}>
      <Heading as="h1" style={styles.h1}>
        Een chef heeft geannuleerd
      </Heading>
      <Text style={styles.lead}>{greeting}</Text>
      <Text style={styles.para}>
        <strong>{chefName}</strong> is verhinderd en kan de dienst bij{" "}
        {companyName} op {shiftWhen} niet werken.
      </Text>

      <Text style={styles.para}>
        {hoursUntilShift >= 1
          ? `De dienst start over ${Math.round(hoursUntilShift)} uur. `
          : ""}
        {COMPANY_RULES.replacement.text} In het portaal ziet u hoe het ervoor staat.
      </Text>

      {hubUrl && (
        <Section style={{ textAlign: "center", margin: "28px 0 8px" }}>
          <Link href={hubUrl} style={styles.button}>
            Bekijk dienst
          </Link>
        </Section>
      )}

      <Text style={styles.small}>
        Vragen? Bel Chef &amp; Serve direct. Onze excuses voor het ongemak.
      </Text>
    </EmailLayout>
  );
}
