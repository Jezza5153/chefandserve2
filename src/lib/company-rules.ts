/**
 * What the company charges, promises and leaves to the office, in one list. The assistant reads it,
 * and a screen that names such a rule takes it from here.
 *
 * "published": it stands in the terms, on the website or in the portal, so it may be told to anybody it concerns.
 * "open": nobody decided it, or the sources differ. Then the text holds no amount, term or yes or no:
 * the office decides. When the owner decides an open rule, change its status, text and source here,
 * and the terms or the page that says something else.
 */
import { officePhone, site } from "@/lib/site";

export type Audience = "client" | "chef";

export type CompanyRule = {
  topic: string;
  /** Who may hear it. The office hears everything. */
  audience: Audience[];
  status: "published" | "open";
  text: string;
  /** What only the office hears on top of it: how the system handles this. */
  office?: string;
  source: string;
};

/** Article 6 of the terms: which part of the agreed rate for the planned hours a client pays. */
export const FREE_FROM_HOURS = 48;
export const HALF_FROM_HOURS = 24;
const PAYMENT_DAYS = 14;
const OBJECTION_WORKING_DAYS = 5;
/** The number the portal shows as well. */
const PHONE = officePhone();
const PHONE_SHOWN = PHONE === site.phone ? site.phoneDisplay : PHONE;

export function clientCancellationPercent(startsAt: Date, now: Date): 0 | 50 | 100 {
  const hoursAhead = (startsAt.getTime() - now.getTime()) / 3_600_000;
  if (hoursAhead > FREE_FROM_HOURS) return 0;
  return hoursAhead >= HALF_FROM_HOURS ? 50 : 100;
}

const TERMS = "algemene voorwaarden, artikel";

export const COMPANY_RULES = {
  contact: {
    topic: "Kantoor bereiken",
    audience: ["client", "chef"],
    status: "published",
    text: `${PHONE_SHOWN ? `Bel ${PHONE_SHOWN} of mail` : "Mail"} ${site.email}. Is er haast bij, noem dat dan als eerste. Zeg niet dat er altijd iemand opneemt.`,
    source: "algemene voorwaarden, contact",
  },
  clientCancels: {
    topic: "Klant annuleert een dienst",
    audience: ["client"],
    status: "published",
    text: `Meer dan ${FREE_FROM_HOURS} uur van tevoren kosteloos. Tussen ${FREE_FROM_HOURS} en ${HALF_FROM_HOURS} uur van tevoren 50% en binnen ${HALF_FROM_HOURS} uur 100% van het afgesproken tarief voor de geplande uren. De klant vraagt de annulering aan bij de dienst in het portaal; kantoor bevestigt.`,
    office: "Het systeem factureert dit niet vanzelf: kantoor zet het bedrag zelf als losse regel op een conceptfactuur. Kreeg de klant bij het aanvragen al een bedrag te zien, dan staat dat bij het verzoek.",
    source: `${TERMS} 6`,
  },
  waiver: {
    topic: "Annuleringskosten kwijtschelden",
    audience: [],
    status: "open",
    text: "Dat beslist de eigenaar. Wijkt een bericht af van de regel, zeg er dan bij welk deel van het tarief wordt weggegeven.",
    source: "nog te bepalen",
  },
  chefCancels: {
    topic: "Chef zegt af of komt niet",
    audience: ["chef"],
    status: "open",
    text: "Meld het meteen bij de dienst in het portaal, met een reden, en bel kantoor als de dienst binnen een dag begint. Of het gevolgen heeft, beslist kantoor.",
    source: "nog te bepalen",
  },
  payWhenClientCancels: {
    topic: "Loon als de klant afzegt",
    audience: ["chef"],
    status: "open",
    text: "Of en hoeveel er wordt doorbetaald, hangt af van het contract en de cao. Kantoor zoekt het uit; zeg niet dat er niets wordt betaald.",
    source: "nog te bepalen",
  },
  replacement: {
    topic: "Vervanging als een chef uitvalt",
    audience: ["client"],
    status: "published",
    text: "We zoeken meteen een vervanger en doen ons best, maar garanderen het niet. Niet geleverde uren hoeven niet te worden betaald.",
    source: `${TERMS} 9`,
  },
  minimumShift: {
    topic: "Kortste dienst",
    audience: ["client"],
    status: "open",
    text: "Kantoor bekijkt per aanvraag of een korte dienst kan. Noem geen minimum en zeg geen ja.",
    source: "nog te bepalen",
  },
  wrongHours: {
    topic: "Ingevulde uren kloppen niet",
    audience: ["client"],
    status: "published",
    text: `Niet tekenen, maar bij de uren "Niet akkoord" kiezen met de reden erbij, binnen ${OBJECTION_WORKING_DAYS} werkdagen.`,
    source: `${TERMS} 7`,
  },
  unsignedHours: {
    topic: "Klant tekent de uren niet",
    audience: ["client"],
    status: "open",
    text: 'Kantoor beslist wat er dan gebeurt. Zeg niet dat de uren vanzelf zijn goedgekeurd, en ook niet dat dat nooit gebeurt. Kloppen ze, dan kan de klant ze tekenen; anders "Niet akkoord" kiezen met de reden erbij.',
    office: "Artikel 7 van de voorwaarden noemt een termijn, maar het systeem keurt niets vanzelf goed: factureren kan pas als kantoor de uren zelf heeft goedgekeurd.",
    source: "voorwaarden en systeem verschillen",
  },
  chefHoursRejected: {
    topic: "Klant keurt minder uren goed",
    audience: ["chef"],
    status: "published",
    text: "Bekijk de reden, pas de uren aan en dien ze opnieuw in, of neem contact op met kantoor. Kies geen kant.",
    source: "chefportaal",
  },
  rates: {
    topic: "Tarieven",
    audience: ["client"],
    status: "published",
    text: "De prijzen op de website zijn vanaf-prijzen, exclusief btw. Het precieze tarief legt kantoor per opdracht schriftelijk vast.",
    source: `website en ${TERMS} 5`,
  },
  surcharges: {
    topic: "Toeslagen voor avond, weekend en feestdagen",
    audience: ["client", "chef"],
    status: "open",
    text: "Er kan een toeslag gelden. Kantoor bevestigt vooraf of en hoeveel; noem geen percentage.",
    source: "nog te bepalen",
  },
  discount: {
    topic: "Korting",
    audience: [],
    status: "open",
    text: "Dat beslist de eigenaar. Er is geen standaardkorting. Laat bij een voorstel zien wat het met de tariefmarge doet.",
    source: "nog te bepalen",
  },
  payment: {
    topic: "Factuur betalen",
    audience: ["client"],
    status: "published",
    text: `Binnen ${PAYMENT_DAYS} dagen na de factuurdatum, tenzij er met de klant schriftelijk iets anders is afgesproken. De vervaldatum staat op de factuur.`,
    source: `${TERMS} 5`,
  },
  invoiceMoment: {
    topic: "Moment van factureren",
    audience: ["client"],
    status: "open",
    text: "We factureren de goedgekeurde uren. Wanneer precies, spreekt kantoor met de klant af.",
    source: "voorwaarden en mail verschillen",
  },
  hiring: {
    topic: "Een chef in dienst nemen",
    audience: ["client"],
    status: "open",
    text: "Dat kan in overleg met kantoor, en er gelden voorwaarden. Noem geen bedrag, en zeg niet dat het gratis is of verboden.",
    office: "Artikel 11 van de voorwaarden noemt een vergoeding, maar een jurist bekijkt die nog.",
    source: "artikel 11 wordt nog door een jurist bekeken",
  },
  payday: {
    topic: "Uitbetaling en loonstrook",
    audience: ["chef"],
    status: "open",
    text: 'Uren gaan mee met de eerstvolgende uitbetaling nadat ze zijn goedgekeurd. Een loonstrook staat bij "Mijn documenten" zodra kantoor hem heeft geplaatst; de schatting in het portaal is geen loonstrook. Noem geen dag; kantoor weet wanneer.',
    source: "nog te bepalen",
  },
  travel: {
    topic: "Reiskosten",
    audience: ["chef"],
    status: "open",
    text: "Dien ze in bij Declaraties, met een bon. Kantoor beslist over het bedrag; noem geen bedrag per kilometer.",
    source: "nog te bepalen",
  },
  sickChef: {
    topic: "Chef is ziek",
    audience: ["chef"],
    status: "published",
    text: "Wens beterschap. Meld de dienst af in het portaal, met een reden. Begint hij binnen een dag, bel dan ook meteen kantoor. Vraag nooit wat iemand heeft.",
    source: "chefportaal",
  },
  sickPay: {
    topic: "Loon bij ziekte",
    audience: ["chef"],
    status: "open",
    text: "Dat hangt af van het contract. Kantoor zoekt het uit; geef geen ja of nee.",
    source: "nog te bepalen",
  },
  sickChefToClient: {
    topic: "Klant vraagt waarom een chef niet komt",
    audience: ["client"],
    status: "published",
    text: "Zeg alleen dat de chef niet beschikbaar is. Noem nooit ziekte of een andere persoonlijke reden.",
    source: "privacyregels",
  },
  damage: {
    topic: "Schade en aansprakelijkheid",
    audience: ["client", "chef"],
    status: "open",
    text: "Geen antwoord op de inhoud en geen schuldige noemen. De eigenaar neemt contact op.",
    source: `${TERMS} 10`,
  },
} as const satisfies Record<string, CompanyRule>;

export type RuleName = keyof typeof COMPANY_RULES;

/** Holds for everybody. For the office: write what they ask, and say it when a text departs from a rule. */
const NEVER_PROMISED = [
  "dat een chef of vervanger zeker komt, tenzij de plaatsing in het systeem is bevestigd",
  "een aankomsttijd, of dat iemand binnen een bepaalde tijd terugbelt",
  "dat kosten vervallen, een korting, een toeslag of een tarief dat nergens staat",
  "een betaaldag, een nettobedrag, of dat ziekte, reiskosten of een afgezegde dienst wordt betaald",
  "dat een verzoek is goedgekeurd of gegevens zijn gewist voordat het systeem dat zegt",
  "een keurmerk, of dat een constructie juridisch in orde is",
];

/** The rules as one block of text for the assistant. The same for everybody on that surface. */
export function companyRulesText(surface: Audience | "office"): string {
  const rules: CompanyRule[] = Object.values(COMPANY_RULES);
  const mine = rules.filter((r) => surface === "office" || r.audience.includes(surface));
  const lines = (status: CompanyRule["status"]) =>
    mine
      .filter((r) => r.status === status)
      .map((r) => `- ${r.topic}: ${r.text}${surface === "office" && r.office ? ` ${r.office}` : ""}`);
  return [
    "Vaste regels",
    ...lines("published"),
    "",
    surface === "office"
      ? "Hierover is nog niets besloten. De eigenaar beslist; doe niet alsof er een regel is"
      : "Hierover beslist kantoor. Zeg dat, en noem geen bedrag, termijn of ja of nee",
    ...lines("open"),
    "",
    "Beloof nooit",
    ...NEVER_PROMISED.map((p) => `- ${p}`),
    ...(surface === "office"
      ? ["Vraagt kantoor om een bericht dat van een regel afwijkt, schrijf het dan en noem in één zin wat er afwijkt."]
      : []),
  ].join("\n");
}
