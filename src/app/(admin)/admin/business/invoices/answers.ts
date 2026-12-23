import type { Answer } from "@/lib/portal-answers";

/** What a button on the invoice pages did. Never a code on the screen. */
export const INVOICE_ANSWERS = {
  // Making a draft
  created: { tone: "done", text: "Concept gemaakt. Controleer de regels en verstuur de factuur naar de klant." },
  extended: { tone: "done", text: "Voor deze periode stond nog een concept open. Wat er nieuw was, is daaraan toegevoegd. Controleer de regels." },
  exists: { tone: "attention", text: "Er is niets nieuws om te factureren. Dit is de factuur die er al was voor die periode." },
  empty: {
    tone: "refused",
    text: "Er is geen factuur gemaakt: in die periode zijn er geen goedgekeurde uren die nog niet op een factuur staan, en ook geen kosten of correcties.",
  },
  "below-zero": {
    tone: "refused",
    text: "Er is geen factuur gemaakt: door een correctie komt het totaal onder nul uit. Wacht tot er meer te factureren is, of maak een creditfactuur.",
  },
  zero: {
    tone: "refused",
    text: "Er is geen factuur gemaakt: het telt op tot nul euro, omdat uren naar nul zijn gecorrigeerd. Is er later weer iets te factureren, dan komt het daarbij.",
  },
  "missing-fields": { tone: "refused", text: "Er is geen factuur gemaakt. Kies een klant en vul beide datums in, met de eerste dag niet na de laatste." },
  "not-made": { tone: "refused", text: "De factuur is niet gemaakt. Probeer het opnieuw." },

  // Sending
  sent: { tone: "done", text: "Factuur verstuurd naar de klant." },
  "already-sent": { tone: "done", text: "Deze factuur was al verstuurd. Er is geen tweede mail gegaan." },
  changed: {
    tone: "refused",
    text: "Er is niets verstuurd: het totaal is veranderd sinds je deze pagina opende. Hieronder staat de factuur zoals hij nu is. Klopt hij, verstuur hem dan.",
  },
  missing: { tone: "refused", text: "Er is niets verstuurd. Hieronder staat wat er nog nodig is." },
  "no-recipient": {
    tone: "refused",
    text: "Er is niets verstuurd: deze klant heeft geen e-mailadres. Vul bij de klant eerst een (factuur-)e-mailadres in.",
  },
  busy: { tone: "refused", text: "Er wordt al een mail verstuurd. Wacht even en ververs de pagina." },
  "mail-failed": {
    tone: "refused",
    text: "De mail is niet aangekomen. De factuur staat wel vast en houdt dit nummer. Verstuur opnieuw: de klant krijgt dan precies deze factuur.",
  },
  "not-sendable": { tone: "refused", text: "Er is niets verstuurd: deze factuur is al betaald of geannuleerd." },
  "sent-by-hand": { tone: "done", text: "Genoteerd dat je de factuur zelf hebt verstuurd." },
  "not-by-hand": { tone: "refused", text: "Er is niets veranderd: dit kan alleen als de factuur vaststaat en nog niet is verstuurd." },

  // After it
  paid: { tone: "done", text: "Betaling geboekt. De factuur is helemaal betaald." },
  "not-paid": { tone: "refused", text: "Er is niets geboekt: een betaling kan alleen op een verstuurde factuur waar nog iets op openstaat." },
  "payment-changed": {
    tone: "refused",
    text: "Er is niets geboekt: er staat nu een ander bedrag open dan op je scherm. Kijk hieronder of de betaling er al bij staat.",
  },
  "payment-day": { tone: "refused", text: "Er is niets geboekt: vul de dag in waarop het geld binnenkwam. Die kan niet in de toekomst liggen. Kijk ook of het jaar klopt." },
  "payment-added": { tone: "done", text: "Betaling geboekt. Hieronder staat wat er nog openstaat." },
  "payment-reversed": { tone: "done", text: "Betaling teruggedraaid. Het bedrag telt niet meer mee." },
  "payment-not-reversed": { tone: "refused", text: "Er is niets veranderd: deze betaling was al teruggedraaid." },
  "payment-paid-back": {
    tone: "refused",
    text: "Er is niets veranderd: van dit geld is al iets terugbetaald. Draai eerst die terugbetaling terug.",
  },
  "credit-made": {
    tone: "done",
    text: "Concept van de creditfactuur gemaakt. Kijk de regels na en verstuur hem naar de klant. Tot dat moment verandert er niets aan de eerste factuur.",
  },
  "credit-exists": {
    tone: "attention",
    text: "Er is geen tweede gemaakt: dit concept van een creditfactuur stond al klaar. Verstuur het, of annuleer het als je andere regels wilt kiezen.",
  },
  "credit-voided": { tone: "done", text: "Concept van de creditfactuur geannuleerd. Aan de eerste factuur is niets veranderd." },
  "dispute-opened": { tone: "done", text: "Genoteerd dat de klant het er niet mee eens is. Er gaan geen herinneringen meer uit tot je het overleg afsluit." },
  "dispute-closed": { tone: "done", text: "Overleg afgesloten. Staat er nog iets open, dan kunnen er weer herinneringen uitgaan." },
  "reminder-sent": { tone: "done", text: "Herinnering verstuurd naar de klant." },
  "reminder-not-sent": { tone: "refused", text: "Er is geen herinnering verstuurd: er is intussen iets veranderd aan deze factuur. Bij Opvolging staat hoe het er nu voor staat." },
  "reminder-failed": { tone: "refused", text: "De herinnering is niet aangekomen en telt niet mee. Kijk of het e-mailadres klopt en probeer het opnieuw." },
  "reminders-paused": { tone: "done", text: "Tot en met die dag gaan er geen herinneringen uit." },
  "reminders-resumed": { tone: "done", text: "Er kunnen weer herinneringen uitgaan." },
  voided: { tone: "done", text: "Concept geannuleerd. De uren en kosten zijn weer vrij om te factureren." },
  "not-voided": {
    tone: "refused",
    text: "Er is niets geannuleerd: alleen een concept kan weg. Klopt er iets niet aan een factuur die vaststaat, maak dan een creditfactuur.",
  },

  // The lines of a draft
  "line-added": { tone: "done", text: "Regel toegevoegd. De bedragen onderaan zijn bijgewerkt." },
  "line-removed": { tone: "done", text: "Regel verwijderd. De bedragen onderaan zijn bijgewerkt." },
  "order-number": { tone: "done", text: "Ordernummer opgeslagen." },
  "cost-removed": { tone: "done", text: "Regel verwijderd. Deze kosten zijn weer vrij en komen op een volgende factuur van deze klant." },
} as const satisfies Record<string, Answer>;

export type InvoiceAnswer = keyof typeof INVOICE_ANSWERS;
