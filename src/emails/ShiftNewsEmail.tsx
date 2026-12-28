import { Heading, Link, Section, Text } from "@react-email/components";
import * as React from "react";

import { EmailLayout, styles } from "./_layout";

/**
 * A short mail about one shift, to a chef or a client. Who gets it and what it says is decided in
 * `src/lib/domain/shift-news.tsx`.
 */
export function ShiftNewsEmail({
  title,
  greeting,
  lines,
  button,
}: {
  title: string;
  greeting: string;
  lines: string[];
  button?: { label: string; href: string };
}) {
  return (
    <EmailLayout preview={title}>
      <Heading as="h1" style={styles.h1}>
        {title}
      </Heading>
      <Text style={styles.lead}>{greeting}</Text>
      {lines.map((line, i) => (
        <Text key={i} style={styles.para}>
          {line}
        </Text>
      ))}
      {button ? (
        <Section style={{ textAlign: "center", margin: "28px 0 8px" }}>
          <Link href={button.href} style={styles.button}>
            {button.label}
          </Link>
        </Section>
      ) : null}
    </EmailLayout>
  );
}
