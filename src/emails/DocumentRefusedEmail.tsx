import { Button, Heading, Text } from "@react-email/components";
import * as React from "react";

import { EmailLayout, styles } from "./_layout";

/**
 * The office looked at a document of a chef and cannot use it. It names the kind of document and the
 * reason, never the name of the file, and points to the own page of the chef behind the login.
 */
export function DocumentRefusedEmail({
  chefName,
  kind,
  reason,
  pageUrl,
}: {
  chefName?: string | null;
  /** What the office calls this kind of document: "Certificaat". */
  kind: string;
  /** A sentence, with a full stop. */
  reason: string;
  pageUrl: string;
}) {
  const greeting = chefName ? `Hoi ${chefName.split(" ")[0]},` : "Hoi,";
  return (
    <EmailLayout preview="We kunnen een document van je niet goedkeuren">
      <Heading as="h1" style={styles.h1}>
        Zet een nieuw document klaar
      </Heading>
      <Text style={styles.lead}>{greeting}</Text>
      <Text style={styles.para}>
        We hebben je document bekeken en kunnen het niet goedkeuren.
      </Text>
      <Text style={styles.para}>
        <strong>Document:</strong> {kind}
        <br />
        <strong>Reden:</strong> {reason}
      </Text>
      <Text style={styles.para}>
        Log in en zet een nieuw exemplaar bij Mijn documenten. Stuur nooit een BSN of een kopie van je ID per mail.
      </Text>
      <Button href={pageUrl} style={styles.button}>
        Naar Mijn documenten
      </Button>
      <Text style={styles.para}>
        Met vriendelijke groet,
        <br />
        Chef &amp; Serve
      </Text>
    </EmailLayout>
  );
}
