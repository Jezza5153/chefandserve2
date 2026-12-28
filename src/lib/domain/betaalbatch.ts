/**
 * Betaalbatches — de agency betaalt haar chefs zelf.
 *
 * Payingit was de partij die uitbetaalde: dit systeem schreef een CSV en hoorde daarna
 * nooit meer iets, waardoor "betaald" een afgeleide was van onze eigen export in plaats
 * van een feit. Nu het bureau het zelf doet, hoort betalen een stap ín dit systeem te zijn.
 *
 * DE GRENS TEGEN DUBBEL BETALEN IS EEN UNIEKE INDEX, geen check in code. Precies één
 * batchregel per chef-factuur, afgedwongen door de database: twee mensen die tegelijk een
 * batch samenstellen kunnen dan niet allebei dezelfde factuur meenemen. Een controle in
 * TypeScript zou dat wél toelaten, en geld dat twee keer weggaat komt niet vanzelf terug.
 * Een geannuleerde batch laat zijn facturen los, zodat ze in een nieuwe batch kunnen.
 *
 * DRIE STAPPEN, ELK MET EEN MENS ERTUSSEN. Samenstellen → bestand genereren → bevestigen
 * dat de bank het heeft uitgevoerd. Het systeem praat niet met de bank; iemand downloadt
 * het bestand en uploadt het. Voor een betaalrun is dat de juiste hoeveelheid wrijving.
 *
 * IBAN's worden versleuteld opgeslagen én versleuteld in de batchregel gekopieerd: een
 * chef die later zijn rekeningnummer wijzigt mag niet met terugwerkende kracht veranderen
 * naar wie de betaling van vorige maand ging.
 */
import { and, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { betaalbatchRegels, betaalbatches, chefInvoices, chefs } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { decryptPii } from "@/lib/crypto";
import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { isBankDay, nextBankDay } from "@/lib/bank-days";
import { getCompanyDetails, missingCompanyDetails } from "@/lib/company-details";
import { amsterdamDayKey, formatDutchDay, parseDutchDateTime } from "@/lib/dutch-time";
import { bouwSepaBestand, isGeldigIban, type SepaBetaling } from "@/lib/sepa";

export type TeBetalen = {
  chefInvoiceId: string;
  chefId: string;
  chefNaam: string;
  bedragCents: number;
  referentie: string | null;
  periode: string | null;
  /** False when we cannot pay this chef: no IBAN, or one that fails its check digits. */
  betaalbaar: boolean;
  reden: string | null;
};

/**
 * Approved chef invoices that are not paid and not already in a batch.
 *
 * Deliberately driven by `chef_invoices` — the ZZP direction that already exists — and not
 * by hours. An hour becomes money the chef may invoice; the invoice is what we owe. Paying
 * straight off hours would pay a chef who has not billed us yet.
 */
export async function getTeBetalen(): Promise<TeBetalen[]> {
  const rows = (await db
    .select({
      chefInvoiceId: chefInvoices.id,
      chefId: chefInvoices.chefId,
      chefNaam: chefs.fullName,
      bedragCents: chefInvoices.amountCents,
      referentie: chefInvoices.reference,
      periodeVan: chefInvoices.periodFrom,
      periodeTot: chefInvoices.periodTo,
      iban: chefs.ibanEncrypted,
    })
    .from(chefInvoices)
    .innerJoin(chefs, eq(chefs.id, chefInvoices.chefId))
    .leftJoin(betaalbatchRegels, eq(betaalbatchRegels.chefInvoiceId, chefInvoices.id))
    .where(
      and(
        eq(chefInvoices.status, "approved"),
        isNull(chefInvoices.paidAt),
        isNull(betaalbatchRegels.id), // nog niet in een batch
        isNull(chefs.deletedAt),
      ),
    )
    .orderBy(desc(chefInvoices.submittedAt))) as {
    chefInvoiceId: string; chefId: string; chefNaam: string; bedragCents: number;
    referentie: string | null; periodeVan: string | null; periodeTot: string | null; iban: string | null;
  }[];

  const uit: TeBetalen[] = [];
  for (const r of rows) {
    let betaalbaar = false;
    let reden: string | null = null;
    if (!r.iban) {
      reden = "geen rekeningnummer bekend";
    } else {
      try {
        betaalbaar = isGeldigIban(await decryptPii(r.iban));
        if (!betaalbaar) reden = "het opgeslagen rekeningnummer klopt niet";
      } catch {
        reden = "rekeningnummer kon niet gelezen worden";
      }
    }
    uit.push({
      chefInvoiceId: r.chefInvoiceId,
      chefId: r.chefId,
      chefNaam: r.chefNaam,
      bedragCents: r.bedragCents,
      referentie: r.referentie,
      periode: r.periodeVan && r.periodeTot ? `${r.periodeVan} t/m ${r.periodeTot}` : null,
      betaalbaar,
      reden,
    });
  }
  return uit;
}

export type BatchResultaat = { ok: true; batchId: string; nummer: string; aantal: number; totaalCents: number } | { ok: false; error: string };

/** "BET-2026-0001" — a fresh number per year, taken from what already exists. */
async function volgendNummer(jaar: string, tx: TxConn): Promise<string> {
  const [r] = await tx
    .select({ hoogste: sql<string | null>`max(${betaalbatches.nummer})` })
    .from(betaalbatches)
    .where(sql`${betaalbatches.nummer} like ${`BET-${jaar}-%`}`);
  const vorige = r?.hoogste ? Number(r.hoogste.split("-")[2]) : 0;
  return `BET-${jaar}-${String(vorige + 1).padStart(4, "0")}`;
}

const dag = (sleutel: string) => formatDutchDay(sleutel, { weekday: "long", day: "numeric", month: "long", year: "numeric" });

/** Why the bank cannot execute on this day, with the first day on which it can. */
function datumProbleem(datum: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datum) || !parseDutchDateTime(datum, "00:00")) {
    return "Vul als uitvoerdatum een dag in die bestaat.";
  }
  const vandaag = amsterdamDayKey(new Date());
  if (datum < vandaag) return `De uitvoerdatum, ${dag(datum)}, is al geweest. De eerste dag die kan is ${dag(nextBankDay(vandaag))}.`;
  if (!isBankDay(datum)) return `Op ${dag(datum)} voert de bank geen betalingen uit. De eerste dag erna die kan is ${dag(nextBankDay(datum))}.`;
  return null;
}

/** One of the invoices was paid or taken by somebody else: the whole batch is off. */
class NietMeerOpen extends Error {}

const isDubbelNummer = (err: unknown) => {
  const { code, cause, message } = (err ?? {}) as { code?: string; cause?: unknown; message?: string };
  return `${code} ${message} ${cause instanceof Error ? cause.message : ""}`.includes("betaalbatches_nummer_unique");
};

/**
 * Compose a batch from the given invoices: all of them, or none. Somebody approved a total on the
 * screen, so a batch never quietly becomes smaller.
 *
 * The IBAN is snapshotted here, still encrypted. Nothing about a chef changing their bank
 * details next month may alter where last month's money went.
 */
export async function maakBetaalbatch(args: {
  chefInvoiceIds: string[];
  uitvoerDatum: string;
  actorUserId: string;
  notitie?: string;
}): Promise<BatchResultaat> {
  const ids = [...new Set(args.chefInvoiceIds)];
  if (ids.length === 0) return { ok: false, error: "Selecteer minstens één factuur." };
  const datumFout = datumProbleem(args.uitvoerDatum);
  if (datumFout) return { ok: false, error: datumFout };

  const kandidaten = (await getTeBetalen()).filter((t) => ids.includes(t.chefInvoiceId));
  const nietMeerOpen: BatchResultaat = {
    ok: false,
    error:
      ids.length === 1
        ? "Deze factuur staat niet meer open: hij is betaald of zit in een andere batch. Er is geen batch gemaakt."
        : "Niet alle gekozen facturen staan nog open: er is er een betaald of in een andere batch gezet. Er is geen batch gemaakt. Kijk de lijst hieronder na en kies opnieuw.",
  };
  if (kandidaten.length !== ids.length) return nietMeerOpen;
  const onbetaalbaar = kandidaten.filter((k) => !k.betaalbaar);
  if (onbetaalbaar.length > 0) {
    return {
      ok: false,
      error: `Kan niet betalen aan ${onbetaalbaar.map((k) => `${k.chefNaam} (${k.reden})`).join(", ")}. Vul het rekeningnummer aan of haal ze uit de selectie.`,
    };
  }

  const totaalCents = kandidaten.reduce((s, k) => s + k.bedragCents, 0);
  const stempel = await stampFromRequest({
    userId: args.actorUserId,
    action: "betaalbatches.created",
    resource: "betaalbatches",
    after: { aantal: kandidaten.length, totaalCents, uitvoerDatum: args.uitvoerDatum },
  });

  const maak = () =>
    withTx(async (tx) => {
      const nummer = await volgendNummer(args.uitvoerDatum.slice(0, 4), tx);
      const [batch] = await tx
        .insert(betaalbatches)
        .values({
          nummer,
          status: "concept",
          uitvoerDatum: args.uitvoerDatum,
          aantalRegels: kandidaten.length,
          totaalCents,
          notitie: args.notitie ?? null,
          aangemaaktDoor: args.actorUserId,
        })
        .returning({ id: betaalbatches.id });

      const facturen = await tx
        .select({ id: chefInvoices.id, bedragCents: chefInvoices.amountCents, iban: chefs.ibanEncrypted })
        .from(chefInvoices)
        .innerJoin(chefs, eq(chefs.id, chefInvoices.chefId))
        .where(and(inArray(chefInvoices.id, ids), eq(chefInvoices.status, "approved"), isNull(chefInvoices.paidAt)))
        .orderBy(chefInvoices.id)
        .for("update", { of: chefInvoices });
      const nu = new Map(facturen.map((f) => [f.id, f]));
      const regels = kandidaten.map((k) => {
        const factuur = nu.get(k.chefInvoiceId);
        if (!factuur?.iban || factuur.bedragCents !== k.bedragCents) throw new NietMeerOpen();
        return {
          batchId: batch!.id,
          chefId: k.chefId,
          chefInvoiceId: k.chefInvoiceId,
          bedragCents: k.bedragCents,
          omschrijving: `Chef en Serve ${k.referentie ? `factuur ${k.referentie}` : "uitbetaling"}${k.periode ? ` ${k.periode}` : ""}`.slice(0, 140),
          naamSnapshot: k.chefNaam,
          ibanEncrypted: factuur.iban,
        };
      });
      const geplaatst = await tx
        .insert(betaalbatchRegels)
        .values(regels)
        .onConflictDoNothing({ target: betaalbatchRegels.chefInvoiceId })
        .returning({ id: betaalbatchRegels.id });
      if (geplaatst.length !== regels.length) throw new NietMeerOpen();

      await recordAuditCore({ ...stempel, resourceId: batch!.id, after: { nummer, ...(stempel.after as object) } }, tx);
      return { ok: true as const, batchId: batch!.id, nummer, aantal: regels.length, totaalCents };
    });

  for (let poging = 1; ; poging++) {
    try {
      return await maak();
    } catch (err) {
      if (err instanceof NietMeerOpen) return nietMeerOpen;
      // Somebody made a batch at the same moment and has this number.
      if (!isDubbelNummer(err) || poging === 5) throw err;
    }
  }
}

/** Of our own company details, what the bank file cannot do without. */
export const NODIG_VOOR_BANK = ["iban", "accountName"] as const;

export type SepaUitkomst = { ok: true; xml: string; bestandsnaam: string } | { ok: false; error: string };

/** Generate the bank file. Flips the batch to `generated` — still not "paid". */
export async function genereerSepa(batchId: string, actorUserId: string): Promise<SepaUitkomst> {
  const [batch] = (await db.select().from(betaalbatches).where(eq(betaalbatches.id, batchId)).limit(1)) as (typeof betaalbatches.$inferSelect)[];
  if (!batch) return { ok: false, error: "Deze batch bestaat niet." };
  if (batch.status === "paid") return { ok: false, error: "Deze batch is al als betaald gemarkeerd." };
  if (batch.status === "cancelled") return { ok: false, error: "Deze batch is geannuleerd." };

  // De facturen opnieuw bekijken: sinds het samenstellen kan er één buiten de bank om zijn betaald.
  const vervallen = await db
    .select({ naam: betaalbatchRegels.naamSnapshot })
    .from(betaalbatchRegels)
    .innerJoin(chefInvoices, eq(chefInvoices.id, betaalbatchRegels.chefInvoiceId))
    .where(
      and(
        eq(betaalbatchRegels.batchId, batchId),
        or(ne(chefInvoices.status, "approved"), isNotNull(chefInvoices.paidAt)),
      ),
    );
  if (vervallen.length > 0) {
    return {
      ok: false,
      error: `De factuur van ${vervallen.map((v) => v.naam).join(", ")} staat niet meer open. Annuleer deze batch en stel een nieuwe samen.`,
    };
  }

  const datumFout = datumProbleem(batch.uitvoerDatum);
  if (datumFout) {
    const nieuwe = "annuleer deze batch en stel een nieuwe samen.";
    return {
      ok: false,
      error:
        batch.status === "generated"
          ? `${datumFout} Staat het bestand al bij de bank, bevestig dan hieronder dat het is uitgevoerd. Alleen als het daar niet staat: ${nieuwe}`
          : `${datumFout} Er is geen bankbestand gemaakt: ${nieuwe}`,
    };
  }

  const bedrijf = await getCompanyDetails();
  const ontbreekt = missingCompanyDetails(bedrijf, [...NODIG_VOOR_BANK]);
  if (ontbreekt.length > 0) {
    return { ok: false, error: `Er is geen bankbestand gemaakt. Bij Bedrijfsgegevens ontbreekt: ${ontbreekt.join(", ")}.` };
  }

  const regels = await db
    .select()
    .from(betaalbatchRegels)
    .where(eq(betaalbatchRegels.batchId, batchId))
    .orderBy(betaalbatchRegels.naamSnapshot, betaalbatchRegels.id);
  const betalingen: SepaBetaling[] = [];
  for (const r of regels) {
    betalingen.push({
      // The bank takes 35 characters at most, and an id with its dashes has 36.
      id: r.id.replaceAll("-", ""),
      naam: r.naamSnapshot,
      iban: await decryptPii(r.ibanEncrypted),
      bedragCents: r.bedragCents,
      omschrijving: r.omschrijving,
    });
  }

  const res = bouwSepaBestand({
    berichtId: batch.nummer,
    opdrachtgeverNaam: bedrijf.accountName,
    opdrachtgeverIban: bedrijf.iban,
    opdrachtgeverBic: bedrijf.bic || undefined,
    uitvoerDatum: batch.uitvoerDatum,
    betalingen,
    aangemaaktOp: new Date(),
  });
  if (!res.ok) return res;

  // Checksum van de inhoud, zodat je later kunt zien of het bestand dat je uploadde
  // hetzelfde is als wat wij hebben gemaakt.
  const checksum = await checksumVan(res.xml);
  const stempel = await stampFromRequest({
    userId: actorUserId,
    action: "betaalbatches.file_generated",
    resource: "betaalbatches",
    resourceId: batchId,
    after: { nummer: batch.nummer, regels: regels.length, checksum },
  });
  // Eén transactie: zonder regel in de audit geen bestand met rekeningnummers.
  let gemaakt = false;
  try {
    gemaakt = await withTx(async (tx) => {
      const rij = await tx
        .update(betaalbatches)
        .set({ status: "generated", gegenereerdOp: new Date(), bestandChecksum: checksum, updatedAt: new Date() })
        .where(and(eq(betaalbatches.id, batchId), inArray(betaalbatches.status, ["concept", "generated"])))
        .returning({ id: betaalbatches.id });
      if (rij.length === 0) return false;
      await recordAuditCore(stempel, tx);
      return true;
    });
  } catch (err) {
    console.error("[betaalbatch] bestand niet vastgelegd:", err instanceof Error ? err.message : "unknown");
    return { ok: false, error: "Het bankbestand is niet gemaakt: we konden niet vastleggen wie het ophaalt. Probeer het zo nog eens." };
  }
  if (!gemaakt) return { ok: false, error: "Deze batch is intussen betaald of geannuleerd." };

  return { ok: true, xml: res.xml, bestandsnaam: `${batch.nummer}.xml` };
}

async function checksumVan(tekst: string): Promise<string> {
  const data = new TextEncoder().encode(tekst);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

/**
 * Confirm the bank executed it. Only now do the invoices become paid.
 *
 * Separate from generating the file on purpose: a bank can refuse a batch, and marking
 * invoices paid off a file that was never executed is how a chef stops being paid while
 * the system insists they were.
 *
 * Batch and invoices in one transaction: an invoice left open in a paid batch could not be
 * settled anymore, by hand or in a new batch.
 */
export async function markeerBetaald(batchId: string, actorUserId: string): Promise<{ ok: true; aantal: number } | { ok: false; error: string }> {
  const stempel = await stampFromRequest({
    userId: actorUserId,
    action: "betaalbatches.marked_paid",
    resource: "betaalbatches",
    resourceId: batchId,
  });
  const aantal = await withTx(async (tx) => {
    const nu = new Date();
    const [batch] = await tx
      .update(betaalbatches)
      .set({ status: "paid", betaaldOp: nu, betaaldDoor: actorUserId, updatedAt: nu })
      .where(and(eq(betaalbatches.id, batchId), eq(betaalbatches.status, "generated")))
      .returning({ nummer: betaalbatches.nummer });
    if (!batch) return null;
    const regels = tx
      .select({ invoiceId: betaalbatchRegels.chefInvoiceId })
      .from(betaalbatchRegels)
      .where(eq(betaalbatchRegels.batchId, batchId));
    const facturen = await tx
      .update(chefInvoices)
      .set({ status: "paid", paidAt: nu, updatedAt: nu })
      .where(and(inArray(chefInvoices.id, regels), isNull(chefInvoices.paidAt)))
      .returning({ id: chefInvoices.id });
    await recordAuditCore({ ...stempel, after: { nummer: batch.nummer, facturen: facturen.length } }, tx);
    return facturen.length;
  });
  if (aantal === null) {
    return { ok: false, error: "Alleen een batch waarvan het bestand is gegenereerd kan op betaald gezet worden." };
  }
  return { ok: true, aantal };
}

/**
 * Annuleer een batch die nog niet betaald is. De facturen komen weer open te staan.
 *
 * De unieke index telt ook regels van een geannuleerde batch, dus de regel laat zijn factuur
 * los. Naam, bedrag en omschrijving blijven staan; welke facturen het waren staat in de audit.
 */
export async function annuleerBetaalbatch(batchId: string, actorUserId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const stempel = await stampFromRequest({
    userId: actorUserId,
    action: "betaalbatches.cancelled",
    resource: "betaalbatches",
    resourceId: batchId,
  });
  const geannuleerd = await withTx(async (tx) => {
    const batch = await tx
      .update(betaalbatches)
      .set({ status: "cancelled", updatedAt: new Date() })
      .where(and(eq(betaalbatches.id, batchId), inArray(betaalbatches.status, ["concept", "generated"])))
      .returning({ nummer: betaalbatches.nummer });
    if (batch.length === 0) return false;
    const regels = await tx
      .select({ invoiceId: betaalbatchRegels.chefInvoiceId })
      .from(betaalbatchRegels)
      .where(eq(betaalbatchRegels.batchId, batchId));
    await tx.update(betaalbatchRegels).set({ chefInvoiceId: null }).where(eq(betaalbatchRegels.batchId, batchId));
    await recordAuditCore(
      { ...stempel, before: { nummer: batch[0].nummer, chefInvoiceIds: regels.map((r) => r.invoiceId) } },
      tx,
    );
    return true;
  });
  return geannuleerd ? { ok: true } : { ok: false, error: "Deze batch is al betaald of geannuleerd." };
}

export async function listBetaalbatches(limit = 25) {
  return (await db.select().from(betaalbatches).orderBy(desc(betaalbatches.createdAt)).limit(limit)) as (typeof betaalbatches.$inferSelect)[];
}
