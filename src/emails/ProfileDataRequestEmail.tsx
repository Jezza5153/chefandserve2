import { Button, Heading, Text } from "@react-email/components";
import * as React from "react";

import { EmailLayout, styles } from "./_layout";

/**
 * "Vraag ontbrekende gegevens". Sent to a chef whose profile is incomplete, with the way to their own
 * page behind the login. It names kinds of data in plain Dutch, and asks for nothing by mail.
 */
export function ProfileDataRequestEmail({
  chefName,
  missingLabels,
  pageUrl,
}: {
  chefName?: string | null;
  missingLabels: string[];
  pageUrl: string;
}) {
  const greeting = chefName ? `Hoi ${chefName.split(" ")[0]},` : "Hoi,";
  return (
    <EmailLayout preview="We missen nog een paar gegevens van je">
      <Heading as="h1" style={styles.h1}>
        Vul je gegevens aan
      </Heading>
      <Text style={styles.lead}>{greeting}</Text>
      <Text style={styles.para}>
        We missen nog een paar gegevens in je profiel. Zonder deze gegevens
        kunnen we je minder goed inplannen of uitbetalen.
      </Text>
      {missingLabels.length > 0 && (
        <>
          <Text style={styles.para}>
            <strong>Nog nodig</strong>
          </Text>
          <Text style={styles.para}>{missingLabels.join(" · ")}</Text>
        </>
      )}
      <Text style={styles.para}>
        Log in en vul ze aan op je eigen pagina. Stuur nooit een BSN of een kopie van je ID per mail.
      </Text>
      <Button href={pageUrl} style={styles.button}>
        Gegevens aanvullen
      </Button>
      <Text style={styles.para}>
        Met vriendelijke groet,
        <br />
        Chef &amp; Serve
      </Text>
    </EmailLayout>
  );
}
