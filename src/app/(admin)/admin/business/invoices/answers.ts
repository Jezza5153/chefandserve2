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
  "sent-by-hand": { tone: "done", text: "Genoteerd dat je de factuur zelf hebt verstuurd. Hij wacht nu op betaling." },
  "not-by-hand": { tone: "refused", text: "Er is niets veranderd: dit kan alleen als de factuur vaststaat en nog niet is verstuurd." },

  // After it
  paid: { tone: "done", text: "Gemarkeerd als betaald." },
  "not-paid": { tone: "refused", text: "Er is niets veranderd: alleen een verstuurde factuur kan op betaald." },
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
