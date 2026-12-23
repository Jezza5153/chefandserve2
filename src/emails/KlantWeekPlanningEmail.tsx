import { Heading, Link, Section, Text } from "@react-email/components";
import * as React from "react";

import { EmailLayout, styles } from "./_layout";

/**
 * Weekly digest sent to a klant when the planner PUBLISHES a week (PR-PLANBORD-2).
 * ONE mail listing the week's shifts with the proposed chef, plus a .ics attachment for
 * their calendar. Nobody said yes yet, so it says "voorgesteld", and it names the number
 * of the office and never the one of a chef. AVG: only the positive, klant-safe fields —
 * never internal notes.
 */
export type KlantWeekShift = {
  when: string;
  role: string;
  chefName: string;
};

export function KlantWeekPlanningEmail({
  contactName,
  companyName,
  weekLabel,
  shifts,
  officePhone,
  hubUrl,
}: {
  contactName?: string | null;
  companyName: string;
  weekLabel: string;
  shifts: KlantWeekShift[];
  officePhone?: string | null;
  hubUrl: string;
}) {
  const n = shifts.length;
  return (
    <EmailLayout preview={`Voorgestelde chefs voor ${weekLabel} (${n})`}>
      <Heading as="h1" style={styles.h1}>
        Voorgestelde chefs voor {weekLabel}
      </Heading>
      <Text style={styles.lead}>Hallo {contactName ?? companyName},</Text>
      <Text style={styles.para}>
        Hieronder ziet u welke chefs wij {companyName} voorstellen. Dit staat nog
        niet vast: zodra een chef bevestigd is, krijgt u daar bericht van.
      </Text>
      <Text style={styles.para}>
        De agenda-bijlage zit ook bij deze mail. Check het portaal voor de
        laatste stand.
      </Text>

      {shifts.map((s, i) => (
        <Section
          key={i}
          style={{ margin: "16px 0", padding: "16px", backgroundColor: "#F7F8FA", borderRadius: "6px" }}
        >
          <Text style={{ ...styles.detailRow, fontWeight: 600 }}>{s.when}</Text>
          <Text style={styles.detailRow}>
            <span style={styles.detailLabel}>Rol</span> {s.role}
          </Text>
          <Text style={styles.detailRow}>
            <span style={styles.detailLabel}>Voorgesteld</span> {s.chefName}
          </Text>
        </Section>
      ))}

      <Section style={{ textAlign: "center", margin: "28px 0 8px" }}>
        <Link href={hubUrl} style={styles.button}>
          Open portaal
        </Link>
      </Section>
      <Text style={styles.small}>
        De bijlage (.ics) zet de voorgestelde diensten in uw agenda. Een vraag of een wijziging, of
        moet u een chef bereiken? Reageer op deze mail of bel ons kantoor
        {officePhone ? ` op ${officePhone}` : ""}.
      </Text>
    </EmailLayout>
  );
}
