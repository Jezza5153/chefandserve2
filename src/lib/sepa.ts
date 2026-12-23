/**
 * SEPA credit transfer file (pain.001.001.03) — pure, no database.
 *
 * The agency is taking payments in-house, so "export a CSV and hope Payingit does the
 * rest" becomes "produce a file the bank actually executes". Every Dutch bank accepts
 * pain.001.001.03 for a bulk SEPA credit transfer, which makes it the one format worth
 * writing: no API, no credentials in this system, no integration to keep alive.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO. It does not talk to a bank. The file is downloaded
 * and uploaded by a person, which keeps a human between "the system thinks it owes money"
 * and "money leaves the account". For a payment run that is the right amount of friction:
 * a wrong invoice can be corrected, a wrong transfer has to be asked back.
 *
 * A malformed file is rejected by the bank — a loud, safe failure. A file that is valid
 * but wrong is not, so IBAN and amount validation happen before anything is written.
 */

import { dutchInputValue } from "@/lib/dutch-time";

/** One payment. Amounts in cents; the XML carries euros with two decimals. */
export type SepaBetaling = {
  /** Unique within the batch; ends up on the bank statement as the end-to-end id. */
  id: string;
  naam: string;
  iban: string;
  bedragCents: number;
  /** What the recipient sees on their statement. */
  omschrijving: string;
};

export type SepaOpdracht = {
  /** Message id; the bank rejects a duplicate, which is a useful double-payment guard. */
  berichtId: string;
  /** Our own name as it should appear as the debtor. */
  opdrachtgeverNaam: string;
  opdrachtgeverIban: string;
  opdrachtgeverBic?: string;
  /** The date the bank should execute. */
  uitvoerDatum: string;
  betalingen: SepaBetaling[];
  /** Injected so the file is reproducible in tests. */
  aangemaaktOp: Date;
};

/** Strip spaces and upper-case; IBANs are written with spaces by humans. */
export function normaliseerIban(iban: string): string {
  return iban.replace(/\s+/g, "").toUpperCase();
}

/** How long an IBAN is, for the countries a SEPA payment can go to. */
const IBAN_LENGTH: Record<string, number> = {
  AD: 24, AL: 28, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20,
  ES: 24, FI: 18, FR: 27, GB: 22, GI: 23, GR: 27, HR: 21, HU: 28, IE: 22, IS: 26, IT: 27,
  LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MD: 24, ME: 22, MK: 19, MT: 31, NL: 18, NO: 15,
  PL: 28, PT: 25, RO: 24, RS: 22, SE: 24, SI: 19, SK: 24, SM: 27, VA: 22,
};

/**
 * The length for its country, and the check digits (ISO 7064 mod-97-10).
 *
 * Worth doing properly rather than only checking the length: a transposed pair of digits
 * gives a valid-looking IBAN that either bounces or, far worse, reaches someone else.
 * One in 97 wrong numbers passes the check digits, which is why the length counts too.
 */
export function isGeldigIban(ruw: string): boolean {
  const iban = normaliseerIban(ruw);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  if (iban.length !== (IBAN_LENGTH[iban.slice(0, 2)] ?? iban.length)) return false;
  const herschikt = iban.slice(4) + iban.slice(0, 4);
  const cijfers = herschikt.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  // Modulo in chunks: the number is far larger than Number.MAX_SAFE_INTEGER.
  let rest = 0;
  for (const c of cijfers) rest = (rest * 10 + Number(c)) % 97;
  return rest === 1;
}

/** XML text escaping. The name field is free text and a "&" in a company name is common. */
function esc(t: string): string {
  return t
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Letters that are no plain letter with an accent, as a bank card writes them, and signs from a phone keyboard. */
const GEWOON: Record<string, string> = {
  Ł: "L", ł: "l", Ø: "O", ø: "o", Đ: "D", đ: "d", Ð: "D", ð: "d", Þ: "Th", þ: "th", ß: "ss", ẞ: "SS",
  Æ: "AE", æ: "ae", Œ: "OE", œ: "oe", ı: "i", "‘": "'", "’": "'", "–": "-", "—": "-",
};
/** Accents off, and the letters above written out. */
const gewoneLetters = (t: string) =>
  t.normalize("NFD").replace(/\p{M}/gu, "").replace(/[^ -~]/gu, (teken) => GEWOON[teken] ?? teken);

const LETTER_BUITEN_AZ = /[^A-Za-z\P{L}]/u;
/** The bank can read every letter. A name that loses one is the name of somebody else. */
const isLeesbaar = (naam: string) => sepaTekst(naam, 70) !== "" && !LETTER_BUITEN_AZ.test(gewoneLetters(naam));

/**
 * SEPA allows a restricted character set; anything else can be silently mangled or the
 * whole file refused. Transliterate what we can and drop what we cannot, so a chef called
 * "Müller" arrives as "Muller" instead of breaking the run.
 */
export function sepaTekst(t: string, maxLengte: number): string {
  const vervangen = gewoneLetters(t)
    // "&" hoort niet bij de toegestane tekens, maar hem wegstrepen maakt van
    // "Chef & Serve" het onherkenbare "Chef Serve" op het bankafschrift.
    .replace(/&/g, " en ")
    .replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return vervangen.slice(0, maxLengte);
}

const euro = (cents: number) => (cents / 100).toFixed(2);

export type SepaResultaat = { ok: true; xml: string } | { ok: false; error: string };

export function bouwSepaBestand(o: SepaOpdracht): SepaResultaat {
  if (o.betalingen.length === 0) return { ok: false, error: "Er staan geen betalingen in deze batch." };
  if (!isGeldigIban(o.opdrachtgeverIban)) {
    return { ok: false, error: "Ons eigen rekeningnummer klopt niet. Controleer het bij Bedrijfsgegevens." };
  }
  if (!isLeesbaar(o.opdrachtgeverNaam)) {
    return { ok: false, error: "In de naam bij onze rekening staat een letter die de bank niet kan lezen, of er staat geen letter in. Pas hem aan bij Bedrijfsgegevens." };
  }
  for (const b of o.betalingen) {
    if (!isLeesbaar(b.naam)) {
      return {
        ok: false,
        error: `De naam van ${b.naam.trim() || "een chef"} kan niet in het bankbestand: de bank leest alleen gewone letters. Zet bij de chef de naam zoals die op de bankpas staat. Annuleer daarna deze batch en stel een nieuwe samen.`,
      };
    }
    if (!sepaTekst(b.omschrijving, 140)) {
      return { ok: false, error: `De omschrijving bij ${b.naam} is leeg of heeft geen tekens die de bank kan lezen.` };
    }
    if (!isGeldigIban(b.iban)) return { ok: false, error: `Ongeldig IBAN bij ${b.naam}.` };
    if (!Number.isInteger(b.bedragCents) || b.bedragCents <= 0) {
      return { ok: false, error: `Ongeldig bedrag bij ${b.naam}.` };
    }
  }
  const ids = new Set(o.betalingen.map((b) => b.id));
  if (ids.size !== o.betalingen.length) return { ok: false, error: "Dubbele regel-id's in de batch." };

  const totaal = o.betalingen.reduce((s, b) => s + b.bedragCents, 0);
  // The file names no time zone, so a bank reads this as Dutch time.
  const stamp = dutchInputValue(o.aangemaaktOp) + o.aangemaaktOp.toISOString().slice(16, 19);

  const regels = o.betalingen
    .map(
      (b) => `      <CdtTrfTxInf>
        <PmtId><EndToEndId>${esc(sepaTekst(b.id, 35))}</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">${euro(b.bedragCents)}</InstdAmt></Amt>
        <Cdtr><Nm>${esc(sepaTekst(b.naam, 70))}</Nm></Cdtr>
        <CdtrAcct><Id><IBAN>${normaliseerIban(b.iban)}</IBAN></Id></CdtrAcct>
        <RmtInf><Ustrd>${esc(sepaTekst(b.omschrijving, 140))}</Ustrd></RmtInf>
      </CdtTrfTxInf>`,
    )
    .join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${esc(sepaTekst(o.berichtId, 35))}</MsgId>
      <CreDtTm>${stamp}</CreDtTm>
      <NbOfTxs>${o.betalingen.length}</NbOfTxs>
      <CtrlSum>${euro(totaal)}</CtrlSum>
      <InitgPty><Nm>${esc(sepaTekst(o.opdrachtgeverNaam, 70))}</Nm></InitgPty>
    </GrpHdr>
    <PmtInf>
      <PmtInfId>${esc(sepaTekst(o.berichtId, 35))}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <BtchBookg>true</BtchBookg>
      <NbOfTxs>${o.betalingen.length}</NbOfTxs>
      <CtrlSum>${euro(totaal)}</CtrlSum>
      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl></PmtTpInf>
      <ReqdExctnDt>${o.uitvoerDatum}</ReqdExctnDt>
      <Dbtr><Nm>${esc(sepaTekst(o.opdrachtgeverNaam, 70))}</Nm></Dbtr>
      <DbtrAcct><Id><IBAN>${normaliseerIban(o.opdrachtgeverIban)}</IBAN></Id></DbtrAcct>
      <DbtrAgt><FinInstnId>${o.opdrachtgeverBic ? `<BIC>${esc(o.opdrachtgeverBic)}</BIC>` : "<Othr><Id>NOTPROVIDED</Id></Othr>"}</FinInstnId></DbtrAgt>
      <ChrgBr>SLEV</ChrgBr>
${regels}
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>
`;
  return { ok: true, xml };
}
