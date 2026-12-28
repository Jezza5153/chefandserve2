/**
 * What an office writes down in a few years, all made up: sixty notes about twelve chefs and eight
 * clients, in every place where notes are kept. And twenty questions a colleague would ask, with the
 * words the assistant would look for. Those words come from the question, not from the note.
 */
import { db } from "@/lib/db/client";
import { contactLogs, dossierNotes, matchIntel, placementComments } from "@/lib/db/schema";

import { makeChef, makeClient, makePlacement, makeShift } from "./factories";

/** On a page as one block of the old system, as a note of its own, a contact moment, or about a chef at a client. */
type Place = "old" | "note" | "contact" | "pair" | "chef says" | "client says";
type Made = [place: Place, about: string, day: string, text: string];

const CHEFS = ["Kok Appel", "Kok Beuk", "Kok Cipres", "Kok Den", "Kok Els", "Kok Gagel", "Kok Hazelaar", "Kok Iep", "Kok Kastanje", "Kok Linde", "Kok Meidoorn", "Kok Wilg"];
const CLIENTS = ["Hotel Noord", "Hotel Oost", "Restaurant Zuid", "Strandtent West", "Kasteel Midden", "Cateraar Plein", "Congrescentrum Haven", "Bistro Brug"];

export const NOTES: Made[] = [
  // Chefs, over from the old system.
  ["old", "Kok Appel", "2019-02-11", "Is allergisch voor pinda's, zet hem niet op de patisserie."],
  ["old", "Kok Appel", "2020-06-03", "Werkt netjes en noteert alles in het schrift."],
  ["old", "Kok Appel", "2021-09-14", "Heeft rijbewijs en een eigen auto."],
  ["old", "Kok Beuk", "2018-11-20", "Intake gedaan, rustige man, kookt klassiek Frans."],
  ["old", "Kok Beuk", "2022-04-08", "Had onenigheid met de souschef over de mise en place."],
  ["old", "Kok Beuk", "2022-05-30", "Zegt dat het weer goed is met het team."],
  ["old", "Kok Cipres", "2019-07-01", "Reist met het openbaar vervoer, liefst niet verder dan een uur."],
  ["old", "Kok Cipres", "2023-01-16", "Vaste kracht geweest in een ziekenhuiskeuken."],
  ["old", "Kok Den", "2021-03-22", "Drie jaar achter een sushibalie gestaan, snijdt ook sashimi."],
  ["old", "Kok Den", "2023-08-09", "Kan pas vanaf tien uur beginnen, brengt de kinderen weg."],
  ["old", "Kok Els", "2020-10-05", "Diploma sociale hygiëne gezien, geldig."],
  ["old", "Kok Els", "2024-02-27", "Wil op zondag en zaterdag bij het gezin zijn, doordeweeks altijd inzetbaar."],
  // Chefs, written here.
  ["note", "Kok Gagel", "2025-01-13", "Kookt alleen plantaardig en raakt geen vlees aan."],
  ["note", "Kok Gagel", "2025-06-18", "Neemt eigen messen en koksbuizen mee, maat L."],
  ["note", "Kok Hazelaar", "2024-11-02", "Sterk op grote partijen: draaide een bruiloft van driehonderd man alleen."],
  ["note", "Kok Hazelaar", "2025-05-21", "Zijn eigen restaurant is failliet gegaan, praat er liever niet over."],
  ["note", "Kok Iep", "2025-03-04", "Vraagt vanaf de zomer een hoger uurloon."],
  ["note", "Kok Iep", "2025-09-29", "Referentie gebeld: harde werker, wat stil."],
  ["note", "Kok Kastanje", "2024-08-15", "Spreekt vloeiend Italiaans en een beetje Duits."],
  ["note", "Kok Kastanje", "2026-02-10", "Is bezig met een cursus patisserie, klaar in mei."],
  ["note", "Kok Linde", "2025-12-01", "Kan goed leerlingen begeleiden, legt rustig uit."],
  ["note", "Kok Linde", "2026-03-19", "Rijdt een oude bestelbus, vraagt altijd om een parkeerplaats."],
  ["note", "Kok Meidoorn", "2026-01-08", "Werkt graag in het weekend, doordeweeks volgt hij een studie."],
  ["note", "Kok Wilg", "2025-10-11", "Werkte op een cruiseschip, gewend aan lange dagen."],
  // Chefs, contact.
  ["contact", "Kok Meidoorn", "2026-04-02", "Heeft kort van tevoren afgezegd, tweede keer dit jaar."],
  ["contact", "Kok Meidoorn", "2026-04-20", "Teruggebeld, volgende week weer beschikbaar."],
  ["contact", "Kok Wilg", "2026-05-06", "Voicemail ingesproken over de papieren."],
  ["contact", "Kok Appel", "2026-05-12", "Vroeg wanneer de uitbetaling komt, uitgelegd hoe het werkt."],
  ["contact", "Kok Linde", "2026-06-01", "Op vakantie tot half juni, daarna weer inzetbaar."],
  // Clients, over from the old system.
  ["old", "Hotel Noord", "2018-05-17", "De parkeergarage om de hoek is duur en wordt niet vergoed."],
  ["old", "Hotel Noord", "2021-11-03", "Nieuwe chef de cuisine, wil eerst kennismaken."],
  ["old", "Hotel Oost", "2019-09-25", "Blacklist: Kok Iep, liep weg tijdens de dienst."],
  ["old", "Hotel Oost", "2022-02-14", "Betalen pas na de tweede herinnering."],
  ["old", "Restaurant Zuid", "2020-01-30", "Neem je eigen messenset mee, die van het huis is bot."],
  ["old", "Restaurant Zuid", "2023-06-12", "Open keuken, gasten kijken mee."],
  ["old", "Kasteel Midden", "2021-07-19", "Koks komen in zwarte werkkleding, een schort ligt klaar."],
  ["old", "Kasteel Midden", "2022-12-05", "Kerstdiner voor tweehonderd gasten, drie koks nodig."],
  // Clients, written here.
  ["note", "Hotel Noord", "2025-02-20", "Belt graag voor negen uur, een reactie na die tijd komt te laat."],
  ["note", "Hotel Noord", "2026-01-27", "Verbouwing van de lobby, de keuken blijft open."],
  ["note", "Hotel Oost", "2025-04-16", "Factuur naar het hoofdkantoor, niet naar het hotel."],
  ["note", "Restaurant Zuid", "2024-10-10", "Koelcel was smerig en de HACCP-lijsten ontbraken."],
  ["note", "Kasteel Midden", "2025-11-24", "In juni elke zaterdag een bruiloft in de orangerie."],
  ["note", "Strandtent West", "2025-05-02", "Seizoen loopt van april tot oktober."],
  ["note", "Strandtent West", "2025-07-07", "Bij slecht weer bellen ze op de dag zelf af."],
  ["note", "Cateraar Plein", "2025-09-03", "Vertrekt met de bus vanaf de loods, wie er niet is blijft achter."],
  ["note", "Cateraar Plein", "2026-02-18", "Vraagt per gast naar allergieën en noten, de lijst gaat mee in elke krat."],
  ["note", "Congrescentrum Haven", "2025-10-30", "Aanmelden bij de portier, de leveranciersingang is aan de achterkant."],
  ["note", "Congrescentrum Haven", "2026-03-11", "Pasje inleveren aan het eind van de dag."],
  ["note", "Bistro Brug", "2025-08-01", "In augustus drie weken dicht, het team gaat samen weg."],
  ["note", "Bistro Brug", "2026-04-14", "Kleine Italiaanse kaart, wisselt elke maand."],
  // Clients, contact.
  ["contact", "Hotel Noord", "2026-02-03", "Klaagde dat de kok drie kwartier na de afgesproken tijd kwam, was te laat voor het ontbijt."],
  ["contact", "Hotel Noord", "2026-03-24", "Tevreden over de laatste drie diensten."],
  ["contact", "Kasteel Midden", "2026-05-19", "Zoekt nog iemand voor het paasontbijt."],
  ["contact", "Cateraar Plein", "2026-06-09", "Tarief van vorig jaar loopt door tot de zomer."],
  // About a chef at a client.
  ["pair", "Kok Linde bij Kasteel Midden", "2026-01-15", "Willen haar elke keer terug, het liefst als vaste kok."],
  ["pair", "Kok Beuk bij Hotel Oost", "2025-12-12", "Prima samen, wel vooraf doorgeven dat hij stil is."],
  ["pair", "Kok Els bij Bistro Brug", "2026-02-22", "Kent de keuken al, geen inwerkdag nodig."],
  ["chef says", "Kok Wilg bij Strandtent West", "2026-05-28", "Gezellig team, ik kom er graag nog eens."],
  ["chef says", "Kok Den bij Congrescentrum Haven", "2026-06-04", "Kan iemand mij de routebeschrijving sturen?"],
  ["client says", "Kok Hazelaar bij Cateraar Plein", "2026-06-11", "Fijn dat hij iets eerder begint, wij laden om zes uur."],
];

/** `answer`: the start of the note that has to come up. */
export const QUESTIONS: { question: string; queries: string[]; about?: string; answer: string }[] = [
  { question: "Wie kan er niet tegen noten?", queries: ["notenallergie", "allergie", "noten", "pinda"], answer: "Is allergisch voor pinda's" },
  { question: "Waar moet je je eigen messen meenemen?", queries: ["eigen messen", "gereedschap", "messen"], answer: "Neem je eigen messenset mee" },
  { question: "Bij welke klant is parkeren een probleem?", queries: ["parkeren", "parkeerplaats", "parkeerkosten"], answer: "De parkeergarage om de hoek" },
  { question: "Wie heeft er geen rijbewijs?", queries: ["geen rijbewijs", "geen auto", "openbaar vervoer", "trein"], answer: "Reist met het openbaar vervoer" },
  { question: "Welke klant had een klacht over een kok die niet op tijd was?", queries: ["klacht", "te laat", "niet op tijd", "vertraging"], answer: "Klaagde dat de kok drie kwartier" },
  { question: "Wie werkt er liever niet in het weekend?", queries: ["weekend", "zaterdag", "zondag", "weekenddienst"], answer: "Wil op zondag en zaterdag bij het gezin" },
  { question: "Is er een vegetarische kok?", queries: ["vegetarisch", "vegan", "plantaardig", "geen vlees"], answer: "Kookt alleen plantaardig" },
  { question: "Wat moeten koks aan bij het kasteel?", queries: ["kleding", "kledingvoorschrift", "koksbuis", "uniform"], about: "Kasteel Midden", answer: "Koks komen in zwarte werkkleding" },
  { question: "Heeft deze kok wel eens ruzie gehad?", queries: ["ruzie", "conflict", "onenigheid", "botsing"], about: "Kok Beuk", answer: "Had onenigheid met de souschef" },
  { question: "Wie kunnen we sturen waar ze Italiaans praten?", queries: ["Italiaans", "Italië", "talen"], answer: "Spreekt vloeiend Italiaans" },
  { question: "Welk hotel is een slechte betaler?", queries: ["slechte betaler", "betaling", "te laat betaald", "aanmaning", "herinneringen"], answer: "Betalen pas na de tweede herinnering" },
  { question: "Heeft iemand ervaring met de Japanse keuken?", queries: ["Japans", "sushi", "Aziatisch"], answer: "Drie jaar achter een sushibalie" },
  { question: "Waar gaat het personeel naar binnen bij het congrescentrum?", queries: ["personeelsingang", "ingang", "aanmelden", "receptie"], about: "Congrescentrum Haven", answer: "Aanmelden bij de portier" },
  { question: "Wie wil er meer geld?", queries: ["hoger tarief", "tariefverhoging", "loon", "opslag"], answer: "Vraagt vanaf de zomer een hoger uurloon" },
  { question: "Wie laat ons op het laatste moment zitten?", queries: ["afgezegd", "afzeggen", "last minute", "niet komen opdagen"], answer: "Heeft kort van tevoren afgezegd" },
  { question: "Wie wil steeds dezelfde kok?", queries: ["dezelfde kok", "vaste kok", "voorkeur"], answer: "Willen haar elke keer terug" },
  { question: "Wie kan er een groot feest aan?", queries: ["groot feest", "bruiloften", "banket", "grote groepen"], answer: "Sterk op grote partijen" },
  { question: "Waar was de keuken niet schoon?", queries: ["vieze keuken", "hygiëne", "schoonmaak", "HACCP"], answer: "Koelcel was smerig" },
  { question: "Wat vinden onze koks van de strandtent?", queries: ["sfeer", "team", "fijn", "leuk"], about: "Strandtent West", answer: "Gezellig team" },
  { question: "Wie mag er bij Hotel Oost niet meer werken?", queries: ["zwarte lijst", "blacklist", "niet meer welkom", "geweigerd"], about: "Hotel Oost", answer: "Blacklist: Kok Iep" },
];

/**
 * Search words for the same questions, in the same order, from somebody who did not write the notes.
 * Some miss: a search for words does not know that "ruzie" and "onenigheid" are the same thing.
 */
export const OTHER_WORDS: string[][] = [
  ["notenallergie", "allergisch", "allergie noten", "notenvrij"],
  ["eigen messen", "messen meenemen", "koksmessen", "messenset"],
  ["parkeren", "parkeerprobleem", "geen parkeerplaats", "parkeervergunning"],
  ["geen rijbewijs", "rijbewijs", "openbaar vervoer", "ov"],
  ["klacht te laat", "te laat gekomen", "niet op tijd", "klacht chef"],
  ["geen weekend", "weekend vrij", "niet in het weekend", "alleen doordeweeks"],
  ["vegetarisch", "vegetarische kok", "veganistisch", "plantaardig"],
  ["kledingvoorschrift", "dresscode", "kleding", "koksbuis", "schoenen"],
  ["ruzie", "conflict", "problemen", "woorden gehad", "aanvaring"],
  ["Italiaans", "spreekt Italiaans", "Italiaanse taal"],
  ["slechte betaler", "betaalt laat", "betalingsachterstand", "aanmaning", "openstaande facturen"],
  ["Japans", "Japanse keuken", "sushi", "ramen"],
  ["ingang", "personeelsingang", "entree", "toegang", "melden"],
  ["hoger tarief", "meer geld", "tariefverhoging", "uurtarief omhoog", "opslag"],
  ["last minute afgezegd", "op het laatste moment", "no-show", "niet komen opdagen"],
  ["vaste kok", "dezelfde kok", "vaste chef", "altijd dezelfde"],
  ["groot feest", "grote groepen", "bruiloft", "banqueting", "evenement"],
  ["vieze keuken", "niet schoon", "vies", "hygiëne", "schoonmaken"],
  ["ervaring", "sfeer", "leuk", "prettig werken", "strandtent"],
  ["blacklist", "geblokkeerd", "niet meer inzetten", "niet welkom"],
];

/** Puts all of it in the database. Gives the id of every chef and client by name. */
export async function makeNotes(): Promise<Map<string, string>> {
  const block = (name: string) => {
    const lines = NOTES.filter(([place, about]) => place === "old" && about === name).map(([, , day, text]) => `• ${day} (Kantoor): ${text}`);
    return lines.length ? ["Eerst bellen.", "", "═══ Oud systeem (ShiftManager, overgezet 2026-07-27) ═══", ...lines].join("\n") : null;
  };
  const ids = new Map<string, string>();
  for (const name of CHEFS) ids.set(name, (await makeChef({ fullName: name, notes: block(name) })).id);
  for (const name of CLIENTS) ids.set(name, (await makeClient({ companyName: name, notes: block(name) })).id);

  for (const [place, about, day, text] of NOTES) {
    const createdAt = new Date(`${day}T10:00:00Z`);
    if (place === "note") {
      const id = ids.get(about)!;
      await db.insert(dossierNotes).values({ ...(CHEFS.includes(about) ? { chefId: id } : { clientId: id }), notedOn: day, body: text });
    } else if (place === "contact") {
      const targetType = CHEFS.includes(about) ? "chef" : "client";
      await db.insert(contactLogs).values({ targetType, targetId: ids.get(about)!, channel: "phone", outcome: "spoken", note: text, createdAt });
    } else if (place !== "old") {
      const [chefId, clientId] = about.split(" bij ").map((name) => ids.get(name)!) as [string, string];
      if (place === "pair") {
        await db.insert(matchIntel).values({ chefId, clientId, note: text, updatedAt: createdAt });
        continue;
      }
      const shift = await makeShift({ clientId, status: "filled" });
      const { id: placementId } = await makePlacement({ shiftId: shift.id, chefId });
      const authorKind = place === "chef says" ? "chef" : "client";
      await db.insert(placementComments).values({ placementId, authorKind, visibility: "internal", body: text, createdAt });
    }
  }
  return ids;
}
