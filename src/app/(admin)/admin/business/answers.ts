import type { Answer } from "@/lib/portal-answers";

/**
 * What a button did, per office page. Every code a page can send the browser to is in its map, so a
 * code without a sentence does not compile. The chef and client pages: `PORTAL_ANSWERS`.
 */
type Answers = Record<string, Answer>;

const NO_LONGER = "Er is niets veranderd: deze plaatsing is intussen veranderd. Hieronder zie je de stand van nu.";

export const SHIFT_ANSWERS = {
  created: { tone: "done", text: "Shift opgeslagen. Kies hieronder een chef om voor te stellen." },
  proposed: { tone: "done", text: "Voorgesteld. De chef krijgt bericht; je ziet het antwoord hieronder." },
  "al-voorgesteld": { tone: "attention", text: "Deze chef is al voorgesteld voor deze dienst." },
  geblokkeerd: {
    tone: "refused",
    text: "Niet doorgevoerd. Er staat iets in de weg: papieren of status van de chef, een dag waarop de chef niet beschikbaar is, de klant-blacklist, een andere dienst op dat tijdstip, de regels voor werktijd en rust, of de dienst is al vol. In het rode paneel bij de chef hieronder zie je wat het is, en of je met een reden toch door kunt. Bij een harde grens voor werktijd helpt een reden niet.",
  },
  accepted: { tone: "done", text: "Genoteerd: de chef heeft ja gezegd. Bevestig de plaatsing om de dienst vast te zetten." },
  confirmed: { tone: "done", text: "Bevestigd. De dienst staat vast voor deze chef." },
  rejected: { tone: "done", text: "Afgewezen. Deze chef staat niet meer op de dienst." },
  "placement-terminal": { tone: "refused", text: NO_LONGER },
  uitval: { tone: "refused", text: NO_LONGER },
  completed: { tone: "done", text: "Dienst afgerond." },
  "not-confirmed": { tone: "refused", text: NO_LONGER },
  "not-ended": { tone: "refused", text: "Niets gewijzigd: afronden kan vanaf een uur na het einde van de dienst." },
  "no-client": {
    tone: "attention",
    text: "Dienst afgerond, maar er zijn geen uren aangemaakt: er hoort geen klant meer bij deze dienst.",
  },
  cancelled: { tone: "done", text: "Dienst geannuleerd." },
  "already-cancelled": { tone: "refused", text: "Deze dienst was al geannuleerd." },
  "viewing-as": { tone: "refused", text: "Er is niets veranderd: dit kan niet terwijl je met iemand meekijkt. Stop daar eerst mee." },
  "contact-logged": { tone: "done", text: "Contact genoteerd." },
  "chef-favorite": { tone: "done", text: "Deze chef staat nu bij de favorieten van de klant." },
  "chef-not-favorite": { tone: "done", text: "Deze chef staat niet meer bij de favorieten van de klant." },
  "chef-blocked": { tone: "done", text: "Deze chef is nu geblokkeerd bij de klant." },
  "chef-not-blocked": { tone: "done", text: "Deze chef is niet meer geblokkeerd bij de klant." },
  "comment-placed": { tone: "done", text: "Bericht geplaatst." },
  "comment-empty": { tone: "refused", text: "Er is niets geplaatst: het bericht was leeg." },
  "comment-long": { tone: "refused", text: "Er is niets geplaatst: een bericht mag hooguit 1000 tekens lang zijn." },
  "comment-failed": { tone: "refused", text: "Het bericht is niet geplaatst. Probeer het opnieuw." },
  "notes-saved": { tone: "done", text: "Notities opgeslagen." },
  "intel-saved": { tone: "done", text: "Opgeslagen wat je weet over deze chef bij deze klant." },
} as const satisfies Answers;

export const TEMPLATE_ANSWERS = {
  created: { tone: "done", text: "Template opgeslagen en actief. De shifts worden automatisch aangemaakt." },
  activated: { tone: "done", text: "Geactiveerd. Er worden weer nieuwe shifts aangemaakt." },
  paused: { tone: "done", text: "Gepauzeerd. Er komen geen nieuwe shifts bij; wat er al is blijft staan." },
  "twin-active": {
    tone: "refused",
    text: "Niet geactiveerd: er is al een actieve template voor deze klant op dezelfde dag, tijd en rol.",
  },
  "exception-added": {
    tone: "done",
    text: "Uitzondering toegevoegd. Voor die dag komt er geen shift bij; een shift die er al is, blijft staan.",
  },
  "exception-exists": { tone: "attention", text: "Die dag stond al bij de uitzonderingen." },
  "exception-no-date": { tone: "refused", text: "Datum: kies een dag." },
  "exception-removed": { tone: "done", text: "Uitzondering verwijderd. Voor die dag kan er weer een shift komen." },
  "exception-gone": { tone: "refused", text: "Er is niets verwijderd: deze uitzondering was er niet meer." },
} as const satisfies Answers;

/** The page clears `?ok=` after a few seconds. A refusal stays, so there is time to read it. */
export const PLANNING_ANSWERS = {
  voorstel: { tone: "done", text: "Voorstel gestuurd. De kok krijgt bericht en jij ziet de reactie bij 'Te bevestigen'." },
  "al-voorgesteld": { tone: "done", text: "Deze kok was al voorgesteld voor die dienst. Er is geen dubbel voorstel verstuurd." },
  geblokkeerd: {
    tone: "refused",
    text: "Niet doorgevoerd. Deze kok kan nu niet: papieren niet op orde, niet beschikbaar op die dag, op de blokkeerlijst van de klant, een andere dienst op dat tijdstip, de regels voor werktijd en rust, of de dienst is al vol. In het rode paneel bij deze kok staat wat het is, en of je met een reden toch door kunt. Bij een harde grens voor werktijd helpt een reden niet.",
  },
  bevestigd: { tone: "done", text: "Plaatsing bevestigd. Chef en klant zijn op de hoogte gebracht." },
  "niet-bevestigd": {
    tone: "refused",
    text: "Niet bevestigd: deze plaatsing is intussen gewijzigd of al bevestigd. De lijst is ververst.",
  },
  voorgevuld: { tone: "done", text: "Automatisch vullen is klaar. Chef en klant zien een concept pas als jij publiceert." },
} as const satisfies Answers;

export const AGENDA_ANSWERS = {
  "agenda-aangemaakt": { tone: "done", text: "Afspraak toegevoegd aan de agenda." },
  "agenda-afgerond": { tone: "done", text: "Afspraak afgerond." },
  "agenda-heropend": { tone: "done", text: "Afspraak staat weer open." },
  "agenda-verzet": { tone: "done", text: "Afspraak verzet." },
  "agenda-geannuleerd": { tone: "done", text: "Afspraak geannuleerd." },
  "agenda-ongewijzigd": { tone: "attention", text: "Er is niets veranderd: de afspraak stond al zo of bestaat niet meer." },
  "agenda-nieuwe-link": {
    tone: "attention",
    text: "Er is een nieuwe agendalink. De oude werkt niet meer: zet de nieuwe in de agenda op je telefoon.",
  },
} as const satisfies Answers;

export const REMINDER_ANSWERS = {
  created: { tone: "done", text: "Regel toegevoegd." },
  updated: { tone: "done", text: "Regel opgeslagen." },
  deleted: { tone: "done", text: "Regel verwijderd." },
  "switched-on": { tone: "done", text: "Regel staat aan." },
  "switched-off": { tone: "done", text: "Regel staat uit." },
  gone: { tone: "refused", text: "Er is niets veranderd: deze regel bestaat niet meer." },
} as const satisfies Answers;

export const TEAM_ANSWERS = {
  created: { tone: "done", text: "Collega toegevoegd. De welkomstmail met de inloglink is verstuurd." },
  created_no_email: {
    tone: "attention",
    text: "De welkomstmail is niet verstuurd. Het account is er wel: controleer het e-mailadres en geef zelf door dat inloggen kan.",
  },
} as const satisfies Answers;
