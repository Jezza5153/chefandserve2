/**
 * The general terms for clients: which version counts, and the sentences that name it.
 *
 * Something changed in an article on the page? Give `version` and `validFrom` a new value in the
 * same commit: a confirmed shift remembers the version it was confirmed with.
 */
import { formatEuro } from "@/lib/hours-labels";

export const TERMS = { version: "1.0", validFrom: "2026-05-26", path: "/algemene-voorwaarden" } as const;

/*
 * PROPOSAL, not checked by a lawyer. A client reads the sentences below only with CLIENT_TERMS_ENABLED
 * on. Leave that off until the owner has said that this version is final and is what clients agree to.
 * The confirmation mail, the shift page of the client and the assistant all take the text from here.
 */
export const termsSentence = (version: string) =>
  `Op deze opdracht zijn onze algemene voorwaarden van toepassing (versie ${version}).`;
export const rateText = (cents: number) => `${formatEuro(cents)} per uur, exclusief btw`;
export const RATE_FOLLOWS = "Het tarief bevestigen wij apart.";
