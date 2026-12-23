/**
 * dossier tools — "wat weten we eigenlijk over X?"
 *
 * The notes of a chef or client, straight from the database: what came over from the old system (intakes,
 * voorkeuren, tarief-historie, favorieten en blacklists mét reden) and what the office wrote since.
 * No index and no model, so always available. `knowledge.search` looks over everybody at once.
 *
 * OFFICE ONLY. The notes are internal: they name other klanten, quote conflicts, and record rates.
 * `permission` is the right to open the page with those notes: chefs.write for a chef. Neither tool is in the lists of the chef and klant
 * portals. PII inside the text is redacted before it leaves this module: the model never needs the
 * phone number that happens to sit in an old note (contact details have their own tools:
 * chefs.reachability / clients.reachability).
 */
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/lib/db/client";
import { chefs, clients } from "@/lib/db/schema";
import { readDossier, stoodUnderANote, type DossierNote } from "@/lib/domain/dossier-notes";
import { getLegacyForClient } from "@/lib/domain/legacy-ops";
import { splitOldDossier, type OldPart } from "@/lib/domain/old-dossier";
import { formatDutchDay } from "@/lib/dutch-time";
import { agreedAbout, fromChat } from "@/lib/ai/read-model/facts-in-words";
import { chefIdField, clientIdField } from "@/lib/ai/tools/fields";
import { kopieVan, maandNl } from "@/lib/ai/tools/legacy-ops";
import { defineTool } from "@/lib/ai/tools/registry";
import { redact } from "@/lib/ai/rag/redact";

/** An answer of a tool gets 6,000 characters; the rest is for the name, the counts and the marks of JSON. */
const ROOM = 4500;
/** So much of one long note, or of the text that stands before the old notes. More when there is room left. */
const MOST_OF_ONE = 1400;
/** Shorter than this a cut note says nothing. */
const LEAST_OF_ONE = 200;
const CUT = " … (ingekort)";

/** Cut between two words, unless the last one goes on and on. Never through the middle of one sign. */
const cut = (text: string, room: number) =>
  text.length <= room ? text : text.slice(0, room - CUT.length).replace(/\s+\S{0,40}$|[\uD800-\uDBFF]$/, "") + CUT;
const lengthOf = (lines: string[]) => lines.join("\n").length;

/** The first ones, until the room is used. */
function firstOf(lines: string[], room: number, most: number): string[] {
  const shown: string[] = [];
  for (const line of lines) {
    const next = [...shown, cut(line, most)];
    if (lengthOf(next) > room) break;
    shown.push(next.at(-1)!);
  }
  return shown;
}

/** All of them, the long ones cut at the same length. When they are too many, the first ones. */
function shareOf(lines: string[], room: number): string[] {
  for (let most = Math.floor(room); most > LEAST_OF_ONE; most -= 50) {
    const shown = lines.map((line) => cut(line, most));
    if (lengthOf(shown) <= room) return shown;
  }
  return firstOf(lines, room, LEAST_OF_ONE);
}

const dayOf = (key: string) => formatDutchDay(key, { day: "numeric", month: "long", year: "numeric" });
const by = (author: string | null) => (author ? ` (${author})` : "");

type Part = Omit<OldPart, "sourceKey">;

function lineOf({ notedOn, author, body, below }: Part): string {
  if (notedOn) return `• ${dayOf(notedOn)}${by(author)}: ${body}`;
  const under = below ? `, stond onder de notitie van ${below.notedOn ? dayOf(below.notedOn) : "een onbekende dag"}${by(below.author)}` : "";
  return `• Datum niet bekend${by(author)}${under}: ${body}`;
}

const fromRow = ({ notedOn, author, body }: DossierNote): Part => ({
  notedOn,
  author: author && redact(author).text,
  body: redact(body).text,
  below: null,
});
const onlyUnderANote = ({ body, below }: Part) => below !== null || stoodUnderANote(body);

/** What the model gets of the notes, and the sentence that says how much there is and how old. */
function shape(
  name: string,
  { field, notes }: { field: string; notes: DossierNote[] },
  page: "chefpagina" | "klantpagina",
  agreed: { lines: string[]; total: number },
) {
  const budget = ROOM - lengthOf(agreed.lines);
  // The whole text first: a phone number may stand right where a note is cut.
  const { own, parts: old } = splitOldDossier(redact(field).text);
  const parts: Part[] = [...notes.map(fromRow), ...old];
  const dated = parts.filter((p) => p.notedOn).sort((a, b) => b.notedOn!.localeCompare(a.notedOn!));
  // Agreements, briefing and blacklist go before text that only stood under a note.
  const undated = parts.filter((p) => !p.notedOn).sort((a, b) => Number(onlyUnderANote(a)) - Number(onlyUnderANote(b)));

  const datedLines = dated.map(lineOf);
  const undatedLines = undated.map(lineOf);
  const spare = budget - lengthOf([...datedLines, ...undatedLines]) - 1;
  const general = own ? cut(`Algemene notitie, datum niet bekend: ${own}`, Math.max(MOST_OF_ONE, spare)) : "";
  // One less for each of the two line breaks between the three.
  const room = budget - general.length - 2;
  // Half for each, and what one does not need goes to the other: a long history may not push out the briefing.
  const withoutDay = shareOf(undatedLines, Math.max(room / 2, room - lengthOf(datedLines)));
  const free = room - lengthOf(withoutDay);
  const newest = firstOf(datedLines, free, MOST_OF_ONE);
  // When every note is in, the long ones share what is left.
  const shown = [...(newest.length < datedLines.length ? newest : shareOf(datedLines, free)), ...withoutDay];

  const lines = general ? [general, ...shown] : shown;
  const shortened = lines.filter((line) => line.endsWith(CUT)).length;
  const left = parts.length - shown.length;
  const newestNoteDate = dated[0]?.notedOn ?? null;

  const sentences: string[] = agreed.total > 0 ? [`Kantoor legde ${agreed.total === 1 ? "één afspraak" : `${agreed.total} afspraken`} vast over ${name}.`] : [];
  if (parts.length === 1) {
    sentences.push(`Dossier van ${name}: 1 notitie, ${newestNoteDate ? `van ${dayOf(newestNoteDate)}` : "zonder datum"}.`);
  } else if (parts.length > 1) {
    const age = !newestNoteDate
      ? "allemaal zonder datum"
      : `de nieuwste van ${dayOf(newestNoteDate)}${undated.length > 0 ? `, ${undated.length} zonder datum` : ""}`;
    sentences.push(`Dossier van ${name}: ${parts.length} notities, ${age}.`);
    sentences.push(left > 0 ? `Ik laat er ${shown.length} zien.` : "Ik laat ze allemaal zien.");
  }
  if (general) {
    sentences.push(parts.length > 0 ? "Er staat ook een algemene notitie bij, zonder datum." : `Dossier van ${name}: een algemene notitie, zonder datum.`);
  }
  if (shortened > 0) sentences.push(`${shortened === 1 ? "Eén tekst is" : `${shortened} teksten zijn`} ingekort.`);
  if (left > 0 || shortened > 0) sentences.push(`Alles staat op de ${page}.`);
  if (lines.length > 0) sentences.push("Zeg bij wat je aanhaalt van wanneer het is, of dat de datum niet bekend is.");

  return {
    summary: sentences.join(" "),
    ...(agreed.total > 0 && { lists: [{ field: "afspraken", total: agreed.total }] }),
    data: {
      ...(agreed.total > 0 && { afspraken: agreed.lines }),
      notes: lines.join("\n"),
      noteCount: parts.length,
      shownCount: shown.length,
      undatedCount: undated.length,
      truncated: left > 0 || shortened > 0,
      newestNoteDate,
    },
  };
}

export const chefsDossier = defineTool({
  name: "chefs.dossier",
  title: "Wat weten we over deze chef",
  description:
    "Alles wat we intern over één chef GENOTEERD hebben: gespreksnotities uit het oude systeem (intake, voorkeuren, karakter, wie hem aandroeg, tariefafspraken) en latere notities. Leest het dossier zelf, dus werkt ook als de zoekindex leeg is. Voor 'wat weet je over chef X', 'wie is X', 'waarom werkt X niet bij Y', 'hoeveel vroeg X ook alweer'. Niet voor cijfers (chefs.work_summary), gemeten patronen (chefs.intel_snapshot) of zoeken over iedereen heen (knowledge.search). Read-only, intern.",
  risk: "read",
  permission: { resource: "chefs", action: "write" },
  input: z.object({ chefId: chefIdField }),
  run: async (input, ctx) => {
    const [row] = await db
      .select({ name: chefs.fullName, notes: chefs.notes, vakniveau: chefs.vakniveau, city: chefs.city })
      .from(chefs)
      // deletedAt guard: an AVG-erased chef must stay erased for the assistant too.
      .where(and(eq(chefs.id, input.chefId), isNull(chefs.deletedAt)))
      .limit(1);
    if (!row) throw new Error("deze chef bestaat niet (meer)");
    const dossier = await readDossier({ chefId: input.chefId }, row.notes, ctx.actor.effectivePerms);
    const agreed = await agreedAbout({ chefId: input.chefId }, fromChat(ctx));
    const { summary, data, lists } = shape(row.name, dossier, "chefpagina", agreed);
    return {
      lists,
      data: { name: row.name, vakniveau: row.vakniveau, city: row.city, ...data },
      summary: summary || `Over ${row.name} is nog niets genoteerd. Zeg dat eerlijk in plaats van te gokken.`,
    };
  },
});

export const clientsDossier = defineTool({
  name: "clients.dossier",
  title: "Wat weten we over deze klant",
  description:
    "Alles wat we intern over één klant GENOTEERD hebben: relatie en evaluaties uit het oude systeem (met hoeveel diensten ze daar afnamen), briefings (kleding, parkeren, eigen messen), tarieven, en de favoriete en geblokkeerde chefs met de reden. Leest het dossier zelf, dus werkt ook als de zoekindex leeg is. Voor 'wat moet ik weten voor ik klant X bel', 'waarom staat Y op hun blokkeerlijst', 'wat zijn de afspraken bij X'. Niet voor cijfers (clients.history), gemeten patronen (clients.intel_snapshot) of zoeken over iedereen heen (knowledge.search). Read-only, intern.",
  risk: "read",
  permission: { resource: "clients", action: "read" },
  input: z.object({ clientId: clientIdField }),
  run: async (input, ctx) => {
    const [row] = await db
      .select({ name: clients.companyName, notes: clients.notes, city: clients.city, segment: clients.segment })
      .from(clients)
      .where(and(eq(clients.id, input.clientId), isNull(clients.deletedAt)))
      .limit(1);
    if (!row) throw new Error("deze klant bestaat niet (meer)");
    const dossier = await readDossier({ clientId: input.clientId }, row.notes, ctx.actor.effectivePerms);
    const agreed = await agreedAbout({ clientId: input.clientId }, fromChat(ctx));
    const { summary, data, lists } = shape(row.name, dossier, "klantpagina", agreed);
    // The archive line belongs in the dossier, not only on the admin page: without it
    // "vertel me over Hotel X" answers with nothing for a klant we served for four years.
    const oud = await getLegacyForClient(input.clientId);
    const oudRegel = oud
      ? `In het oude systeem (${kopieVan(oud.bijgewerkt)}) ${oud.diensten.toLocaleString("nl-NL")} diensten, ` +
        (oud.boekteNog
          ? `vanaf ${maandNl(oud.eersteMaand)}. Ze boekten nog toen de kopie werd gemaakt.`
          : `van ${maandNl(oud.eersteMaand)} t/m ${maandNl(oud.laatsteMaand)}. Of ze na de kopie weer boekten, is hier niet bekend.`)
      : "";
    return {
      lists,
      data: {
        name: row.name,
        city: row.city,
        segment: row.segment,
        ...data,
        oudeSysteem: oud,
      },
      summary: summary
        ? `${summary} Noem blacklist-redenen alleen als er naar gevraagd wordt.${oudRegel ? ` ${oudRegel} Tel dat NOOIT op bij de cijfers van dit systeem.` : ""}`
        : oudRegel
          ? `Over ${row.name} staat hier nog geen notitie, maar het is geen onbekende: ${oudRegel} Zeg dat zo — niet "we weten niets".`
          : `Over ${row.name} is nog niets genoteerd. Zeg dat eerlijk in plaats van te gokken.`,
    };
  },
});
