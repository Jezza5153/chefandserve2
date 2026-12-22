import { Heading, Section, Text } from "@react-email/components";
import * as React from "react";

import { formatShiftDay } from "@/lib/hours-labels";

import { EmailLayout, styles } from "./_layout";

/**
 * Sent to the chef when admin has given the final approval on their hours.
 * Hours are now locked. `nextStep` says how this chef gets paid: `chefPaymentStep`.
 */
export function HoursApprovedChefEmail({
  recipientName,
  clientName,
  shiftDate,
  workedHoursLabel,
  expectedAmountEur,
  nextStep,
}: {
  recipientName: string;
  clientName: string;
  shiftDate: Date | string;
  workedHoursLabel: string;
  expectedAmountEur: number;
  nextStep: string;
}): React.ReactElement {
  const firstName = recipientName.split(" ")[0] || "daar";
  const dateLabel = formatShiftDay(shiftDate);
  const amountLabel = `€${expectedAmountEur.toFixed(2).replace(".", ",")}`;

  return (
    <EmailLayout
      preview={`Uren goedgekeurd. ${nextStep}`}
    >
      <Heading as="h1" style={styles.h1}>
        Je uren zijn goedgekeurd
      </Heading>
      <Text style={styles.lead}>Hoi {firstName},</Text>
      <Text style={styles.para}>
        Je uren voor je dienst bij {clientName} op {dateLabel} zijn definitief
        goedgekeurd.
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
          <span style={styles.detailLabel}>Gewerkte uren</span>{" "}
          {workedHoursLabel}
        </Text>
        <Text style={styles.detailRow}>
          <span style={styles.detailLabel}>Vergoeding</span> {amountLabel}
        </Text>
      </Section>

      <Text style={styles.para}>{nextStep}</Text>
    </EmailLayout>
  );
}
