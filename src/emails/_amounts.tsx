import { Text } from "@react-email/components";
import * as React from "react";

import { styles } from "./_layout";

/** One stored surcharge of an approved shift, for the side that reads the mail. */
export type SurchargeRow = { label: string; amountEur: number };

export const mailEuro = (eur: number) => `€${eur.toFixed(2).replace(".", ",")}`;
export const surchargeTotal = (rows: SurchargeRow[]) => rows.reduce((sum, r) => sum + r.amountEur, 0);

/** "Toeslag €26,37 (Nachttoeslag)", a row per rule. Without the percentage: the office agrees on that. */
export function SurchargeRows({ rows, label }: { rows: SurchargeRow[]; label: string }): React.ReactElement {
  return (
    <>
      {rows.map((r, i) => (
        <Text key={i} style={styles.detailRow}>
          <span style={styles.detailLabel}>{label}</span> {`${mailEuro(r.amountEur)} (${r.label})`}
        </Text>
      ))}
    </>
  );
}
