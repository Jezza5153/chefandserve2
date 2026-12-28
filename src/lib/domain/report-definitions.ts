/**
 * What the figures on the report screens mean: the rule in SQL next to the sentence people read.
 *
 * The SQL parts expect the table `shifts` under the name `s`. workers/metrics-snapshot.ts cannot
 * import this file and repeats the rules; tests/db/reports.test.tsx holds the two together.
 */
import { sql } from "drizzle-orm";

/** Work that was agreed: a request may still be declined, a cancelled shift needs nobody. */
export const agreedShift = sql`s.status NOT IN ('request', 'cancelled')`;

/** Filled places of one shift: confirmed or completed, never more than were asked for. */
export const filledPlaces = sql`least((SELECT count(*) FROM placements p WHERE p.shift_id = s.id AND p.status IN ('confirmed', 'completed')), s.headcount)::int`;

export const DEFINITIONS = {
  filled:
    "Bezetting = plekken met een bevestigde of gewerkte chef, gedeeld door alle gevraagde plekken. Geannuleerde diensten en open aanvragen tellen niet mee.",
  revenue:
    "Omzet = goedgekeurde uren × klanttarief, exclusief btw en zonder toeslagen, doorbelaste kosten, correcties en annuleringskosten, geteld op de dag dat de uren zijn goedgekeurd.",
  rateMargin:
    "Tariefmarge = omzet min het uurtarief van de chef. Toeslagen, werkgeverslasten, onkosten en vaste kosten zijn er nog niet af.",
  unapproved:
    "Uren van diensten die voorbij zijn en nog niet zijn goedgekeurd. Ze zitten nog niet in omzet en tariefmarge. Zolang de chef niets heeft ingediend, tellen de geplande uren.",
  noShows:
    "Niet komen opdagen = door kantoor zo gemeld bij de dienst, geteld op de dag van de dienst. De plek telt alleen als gevuld als er een vervanger stond.",
  planned:
    "alle gevraagde plekken × geplande uren × klanttarief, ook plekken waar nog geen chef staat.",
} as const;
