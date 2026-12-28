import { Heading, Section, Text } from "@react-email/components";
import * as React from "react";

import { formatShiftDay } from "@/lib/hours-labels";

import { mailEuro, SurchargeRows, surchargeTotal, type SurchargeRow } from "./_amounts";
import { EmailLayout, styles } from "./_layout";

/**
 * Sent to the client when admin has given the final approval on chef hours
 * for one of their shifts. When the invoice comes is an open rule: COMPANY_RULES.invoiceMoment.
 */
export function HoursApprovedKlantEmail({
  recipientName,
  chefName,
  shiftDate,
  workedHoursLabel,
  amountExVatEur,
  surcharges = [],
}: {
  recipientName: string;
  chefName: string;
  shiftDate: Date | string;
  workedHoursLabel: string;
  /** Everything together, surcharges included. */
  amountExVatEur: number;
  surcharges?: SurchargeRow[];
}): React.ReactElement {
  const firstName = recipientName.split(" ")[0] || "daar";
  const dateLabel = formatShiftDay(shiftDate);

  return (
    <EmailLayout
      preview={`Uren afgerond voor ${dateLabel}`}
    >
      <Heading as="h1" style={styles.h1}>
        Uren zijn afgerond
      </Heading>
      <Text style={styles.lead}>Hallo {firstName},</Text>
      <Text style={styles.para}>
        De uren van {chefName} voor {dateLabel} zijn afgerond.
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
          <span style={styles.detailLabel}>Bedrag excl. btw</span>{" "}
          {mailEuro(amountExVatEur - surchargeTotal(surcharges))}
        </Text>
        {surcharges.length > 0 ? (
          <>
            <SurchargeRows rows={surcharges} label="Toeslag excl. btw" />
            <Text style={styles.detailRow}>
              <span style={styles.detailLabel}>Samen excl. btw</span> {mailEuro(amountExVatEur)}
            </Text>
          </>
        ) : null}
      </Section>

      <Text style={styles.para}>
        We factureren de goedgekeurde uren. Je hoeft nu niets te doen.
      </Text>

      <Text style={styles.small}>
        Vragen over de factuur of de shift? Bel of mail het kantoor.
      </Text>
    </EmailLayout>
  );
}
