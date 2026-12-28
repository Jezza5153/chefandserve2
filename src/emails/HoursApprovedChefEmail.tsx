import { Heading, Section, Text } from "@react-email/components";
import * as React from "react";

import { formatShiftDay } from "@/lib/hours-labels";

import { mailEuro, SurchargeRows, surchargeTotal, type SurchargeRow } from "./_amounts";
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
  surcharges = [],
  nextStep,
}: {
  recipientName: string;
  clientName: string;
  shiftDate: Date | string;
  workedHoursLabel: string;
  /** Everything together, surcharges included. */
  expectedAmountEur: number;
  surcharges?: SurchargeRow[];
  nextStep: string;
}): React.ReactElement {
  const firstName = recipientName.split(" ")[0] || "daar";
  const dateLabel = formatShiftDay(shiftDate);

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
        {surcharges.length > 0 ? (
          <>
            <Text style={styles.detailRow}>
              <span style={styles.detailLabel}>Uren</span>{" "}
              {mailEuro(expectedAmountEur - surchargeTotal(surcharges))}
            </Text>
            <SurchargeRows rows={surcharges} label="Toeslag" />
          </>
        ) : null}
        <Text style={styles.detailRow}>
          <span style={styles.detailLabel}>Vergoeding</span> {mailEuro(expectedAmountEur)}
        </Text>
      </Section>

      <Text style={styles.para}>{nextStep}</Text>
    </EmailLayout>
  );
}
