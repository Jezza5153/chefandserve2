import { Heading, Link, Section, Text } from "@react-email/components";
import * as React from "react";

import { EmailLayout, styles } from "./_layout";

/**
 * Sent to the office when a chef cancels an accepted/confirmed placement.
 * The only mail that carries the chef's reason.
 */
export function ShiftCancelledByChefAdminEmail({
  chefName,
  clientName,
  shiftWhen,
  shiftRole,
  untilStart,
  reason,
  isOpen,
  clientMailed,
  shiftUrl,
}: {
  chefName: string;
  clientName: string;
  shiftWhen: string;
  shiftRole: string;
  /** "Nog 14 uur tot de start." */
  untilStart: string;
  reason: string;
  isOpen: boolean;
  /** False when the client has no address on file, or the mail was refused. */
  clientMailed: boolean;
  shiftUrl: string;
}): React.ReactElement {
  return (
    <EmailLayout preview={`${chefName} annuleert bij ${clientName}. ${untilStart}`}>
      <Heading as="h1" style={styles.h1}>
        Chef heeft geannuleerd
      </Heading>
      <Text style={styles.lead}>
        <strong>{chefName}</strong> kan de dienst bij {clientName} niet werken. {untilStart}
      </Text>

      <Section
        style={{ margin: "24px 0", padding: "16px", backgroundColor: "#F7F8FA", borderRadius: "6px" }}
      >
        <Text style={styles.detailRow}>
          <span style={styles.detailLabel}>Wanneer</span> {shiftWhen}
        </Text>
        <Text style={styles.detailRow}>
          <span style={styles.detailLabel}>Functie</span> {shiftRole}
        </Text>
        <Text style={styles.detailRow}>
          <span style={styles.detailLabel}>Reden</span> {reason}
        </Text>
      </Section>

      <Text style={styles.para}>
        {isOpen
          ? "De dienst staat open. Zoek een vervanger en stel die voor."
          : "Er staan nog genoeg bevestigde chefs op deze dienst."}{" "}
        {clientMailed
          ? "De klant heeft een mail gekregen, zonder de reden."
          : "Let op: de klant heeft geen mail gekregen. Bel de klant zelf, en noem de reden niet."}
      </Text>

      <Section style={{ textAlign: "center", margin: "32px 0" }}>
        <Link href={shiftUrl} style={styles.button}>
          Open de dienst
        </Link>
      </Section>
    </EmailLayout>
  );
}
