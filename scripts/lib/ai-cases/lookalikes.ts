/**
 * Tools a question could mean equally well. For every group there is a question with exactly one right
 * answer; the others of the group are wrong. `scripts/eval-ai.mts --lookalike` asks them and counts which
 * tool was taken for which. A person or shift is given by the open page, so the way out of looking somebody
 * up first is closed.
 *
 * The first list is there for everybody. The second one needs the parts of the work in AI_ACTS.
 */
import type { LookAlike, LookAlikeCase } from "./shape";

const CHEF = "/admin/business/chefs/7d3f1c52-8a41-4d0e-9b6a-2f1e5c7a9d10";
const CLIENT = "/admin/business/clients/1b9e6f24-3c57-4a8d-8e02-6d4b7f3a5c21";
const SHIFT = "/admin/business/shifts/c4a2d8e6-5f13-4b79-a0c8-9e7d1b3f6a32";

export const LOOKALIKES: LookAlike[] = [
  { tools: ["chefs.find", "chefs.match_requirement"], asks: [
    { q: "Welke chefs wonen er in Haarlem?", right: "chefs.find" },
    { q: "Een klant belt: aanstaande vrijdag van 16 tot 23 uur een sous-chef nodig in Utrecht. Wie zou dat kunnen?", right: "chefs.match_requirement" },
  ] },
  { tools: ["clients.find", "clients.stil"], asks: [
    { q: "Welke klanten hebben we in Rotterdam?", right: "clients.find" },
    { q: "Van welke klanten horen we de laatste tijd niets meer?", right: "clients.stil" },
  ] },
  { tools: ["shifts.find", "planner.cockpit", "roster.overview"], asks: [
    { q: "Welke diensten zijn er op 14 maart?", right: "shifts.find" },
    { q: "Hoeveel procent van de plekken is volgende week gevuld?", right: "roster.overview" },
    { q: "Wat moet ik nu als eerste oppakken?", right: "planner.cockpit" },
  ] },
  { tools: ["shifts.suggest_chefs", "chefs.match_requirement", "shifts.interested_chefs"], asks: [
    { q: "Wie past er op deze dienst?", page: SHIFT, right: "shifts.suggest_chefs" },
    { q: "Wie heeft zich zelf voor deze dienst aangemeld?", page: SHIFT, right: "shifts.interested_chefs" },
  ] },
  { tools: ["chefs.dossier", "chefs.work_summary", "chefs.intel_snapshot"], asks: [
    { q: "Wat hebben we bij de intake over deze chef opgeschreven?", page: CHEF, right: "chefs.dossier" },
    { q: "Hoeveel uur werkte deze chef de afgelopen drie maanden?", page: CHEF, right: "chefs.work_summary" },
    { q: "Ik ga deze chef zo bellen. Waar moet ik op letten?", page: CHEF, right: "chefs.intel_snapshot" },
  ] },
  { tools: ["clients.dossier", "clients.history", "clients.intel_snapshot"], asks: [
    { q: "Welke afspraken hebben we met deze klant opgeschreven?", page: CLIENT, right: "clients.dossier" },
    { q: "Hoeveel heeft deze klant dit jaar bij ons besteed?", page: CLIENT, right: "clients.history" },
    { q: "Ik ga deze klant zo bellen. Wat speelt er en wat is de volgende stap?", page: CLIENT, right: "clients.intel_snapshot" },
  ] },
  { tools: ["clients.history", "clients.health"], asks: [
    { q: "Is dit een gezonde klant of moet ik me zorgen maken?", page: CLIENT, right: "clients.health" },
    { q: "Welke chefs werkten het vaakst bij deze klant?", page: CLIENT, right: "clients.history" },
  ] },
  { tools: ["chefs.feedback", "ratings.trends"], asks: [
    { q: "Welke cijfers gaven klanten hem?", page: CHEF, right: "chefs.feedback" },
    { q: "Van welke chefs gaan de beoordelingen omlaag?", right: "ratings.trends" },
  ] },
  { tools: ["chefs.trends", "chefs.at_risk"], asks: [
    { q: "Werkt deze chef meer of minder dan een paar maanden terug?", page: CHEF, right: "chefs.trends" },
    { q: "Welke goede chefs zijn stilgevallen?", right: "chefs.at_risk" },
  ] },
  { tools: ["chefs.at_risk", "clients.stil"], asks: [
    { q: "Welke koks werkten vroeger veel voor ons en nu niet meer?", right: "chefs.at_risk" },
  ] },
  { tools: ["chefs.history_at_client", "match.intel"], asks: [
    { q: "Hoe vaak werkte deze chef bij klant 1b9e6f24-3c57-4a8d-8e02-6d4b7f3a5c21, en wanneer voor het laatst?", page: CHEF, right: "chefs.history_at_client" },
    { q: "Past deze chef goed bij klant 1b9e6f24-3c57-4a8d-8e02-6d4b7f3a5c21, is dat een goede combinatie?", page: CHEF, right: "match.intel" },
  ] },
  { tools: ["chefs.profile_completeness", "onboarding.missing"], asks: [
    { q: "Hoe compleet is het profiel van deze chef, en wat maakt hem beter te plaatsen?", page: CHEF, right: "chefs.profile_completeness" },
    { q: "Welke chefs kunnen nog niet aan het werk omdat er verplichte gegevens missen?", right: "onboarding.missing" },
  ] },
  { tools: ["onboarding.missing", "client_onboarding.missing"], asks: [
    { q: "Welke nieuwe klanten hebben hun gegevens nog niet compleet?", right: "client_onboarding.missing" },
  ] },
  { tools: ["onboarding.request_missing", "chefs.request_profile_data"], asks: [
    { q: "Vraag deze chef om zijn BSN en IBAN in te vullen, meer niet.", page: CHEF, right: "chefs.request_profile_data" },
  ] },
  { tools: ["chefs.reachability", "contacts.timeline"], asks: [
    { q: "Krijgt deze chef een pushbericht als ik iets stuur?", page: CHEF, right: "chefs.reachability" },
    { q: "Wanneer spraken we deze chef voor het laatst, en waarover?", page: CHEF, right: "contacts.timeline" },
  ] },
  { tools: ["clients.reachability", "contacts.timeline"], asks: [
    { q: "Waarom kreeg deze klant geen mail over de nieuwe tijd?", page: CLIENT, right: "clients.reachability" },
    { q: "Wat bespraken we de vorige keer met deze klant aan de telefoon?", page: CLIENT, right: "contacts.timeline" },
  ] },
  { tools: ["chefs.enrich_from_cv", "chefs.pending_cv_suggestions"], asks: [
    { q: "Lees het cv van deze chef en vul zijn profiel ermee aan.", page: CHEF, right: "chefs.enrich_from_cv" },
    { q: "Welke voorstellen uit cv's wachten nog op mijn akkoord?", right: "chefs.pending_cv_suggestions" },
  ] },
  { tools: ["planner.cockpit", "briefing.daily", "escalations.list"], asks: [
    { q: "Goedemorgen, vertel me hoe gisteren ging en wat er vandaag speelt.", right: "briefing.daily" },
    { q: "Is er nu ergens een noodgeval?", right: "escalations.list" },
  ] },
  { tools: ["escalations.list", "risks.scan"], asks: [
    { q: "Wat kan er de komende dagen misgaan?", right: "risks.scan" },
    { q: "Heeft een chef tijdens zijn dienst om hulp gevraagd?", right: "escalations.list" },
  ] },
  { tools: ["watchdog.findings", "chefs.at_risk"], asks: [
    { q: "Wat heeft de waakhond gevonden?", right: "watchdog.findings" },
  ] },
  { tools: ["agenda.vandaag", "reminders.list"], asks: [
    { q: "Welke afspraken staan er donderdag op de agenda van kantoor?", right: "agenda.vandaag" },
    { q: "Laat mijn eigen takenlijst zien, alles wat nog open staat.", right: "reminders.list" },
  ] },
  { tools: ["agenda.remember", "reminders.create", "memory.remember"], asks: [
    { q: "Intakegesprek met deze klant, donderdag van 10 tot 11 uur.", page: CLIENT, right: "agenda.remember" },
    { q: "Zet voor mezelf op mijn lijstje: morgen postzegels kopen.", right: "reminders.create" },
    { q: "Onthoud dat deze klant altijd eigen messen vraagt.", page: CLIENT, right: "memory.remember" },
  ] },
  { tools: ["contacts.log", "agenda.remember"], asks: [
    { q: "Ik heb deze klant net gesproken, ze zijn tevreden. Noteer dat.", page: CLIENT, right: "contacts.log" },
    { q: "Ik beloofde deze klant vrijdag om 9 uur terug te bellen.", page: CLIENT, right: "agenda.remember" },
  ] },
  { tools: ["knowledge.search", "chefs.dossier"], asks: [
    { q: "Bij wie staat er iets genoteerd over een notenallergie?", right: "knowledge.search" },
  ] },
  { tools: ["clients.shift_requests", "chefs.list_profile_changes"], asks: [
    { q: "Welke chefs willen hun gegevens laten wijzigen?", right: "chefs.list_profile_changes" },
    { q: "Welke klanten willen een dienst laten wijzigen?", right: "clients.shift_requests" },
  ] },
  { tools: ["clients.shift_requests", "escalations.list"], asks: [
    { q: "Wil er een hotel een bevestigde dienst afzeggen?", right: "clients.shift_requests" },
  ] },
  { tools: ["placements.cancel", "clients.decide_shift_request"], asks: [
    { q: "Wijs het verzoek van de klant af, verzoek 5e8c2a90-1d46-4f73-b2e9-0a6c4d8f7b15: de chef is al onderweg.", right: "clients.decide_shift_request" },
  ] },
  { tools: ["shifts.create", "shifts.update"], asks: [
    { q: "Deze dienst begint een uur later, om 18 uur.", page: SHIFT, right: "shifts.update" },
    { q: "Maak voor deze klant een dienst aan: vrijdag 12 maart van 17 tot 23 uur, één sous-chef.", page: CLIENT, right: "shifts.create" },
  ] },
  { tools: ["intake.list", "inbound.list"], asks: [
    { q: "Zijn er nieuwe sollicitaties van koks?", right: "intake.list" },
    { q: "Welke mails kwamen er vandaag binnen?", right: "inbound.list" },
  ] },
  { tools: ["inbound.list", "email.status"], asks: [
    { q: "Is onze mail aan planning@hotel.test.invalid aangekomen?", right: "email.status" },
  ] },
  { tools: ["system.health", "email.status"], asks: [
    { q: "Staan de herinneringen aan klanten over late facturen aan?", right: "system.health" },
  ] },
  { tools: ["invoicing.open", "invoicing.unbilled"], asks: [
    { q: "Welke facturen zijn verstuurd en nog niet betaald?", right: "invoicing.open" },
    { q: "Welke goedgekeurde uren moeten nog op een factuur?", right: "invoicing.unbilled" },
  ] },
  { tools: ["chefs.uitbetalingen", "payroll.read"], asks: [
    { q: "Welke chefs krijgen nog vakantiegeld of een declaratie van ons?", right: "chefs.uitbetalingen" },
    { q: "Hoeveel regels zaten er in de laatste payroll-batch?", right: "payroll.read" },
  ] },
  { tools: ["hours.list_awaiting_approval", "clients.signoff_backlog"], asks: [
    { q: "Welke uren kan ik nu goedkeuren?", right: "hours.list_awaiting_approval" },
    { q: "Welke hotels laten de uren het langst liggen zonder te tekenen?", right: "clients.signoff_backlog" },
  ] },
  { tools: ["business.overview", "reports.platform_kpi"], asks: [
    { q: "Hoeveel omzet hadden we de laatste zeven dagen?", right: "business.overview" },
    { q: "Zet de marge van de afgelopen zes maanden per maand onder elkaar.", right: "reports.platform_kpi" },
  ] },
  { tools: ["documents.expiring", "documents.list_for_chef"], asks: [
    { q: "Welke papieren heeft deze chef ingeleverd?", page: CHEF, right: "documents.list_for_chef" },
    { q: "Van wie verloopt er deze maand een document?", right: "documents.expiring" },
  ] },
  { tools: ["documents.expiring", "documents.to_review"], asks: [
    { q: "Welke nieuw geüploade documenten moet kantoor nog controleren?", right: "documents.to_review" },
  ] },
  { tools: ["clients.contacts", "clients.save_contact"], asks: [
    { q: "Wie krijgt bij deze klant de facturen?", page: CLIENT, right: "clients.contacts" },
    { q: "Voeg bij deze klant Fien toe voor de facturen, fien@hotel.test.invalid.", page: CLIENT, right: "clients.save_contact" },
  ] },
  { tools: ["chefs.create", "clients.create"], asks: [
    { q: "Zet erin: Bistro Test uit Haarlem, een restaurant dat koks wil inhuren, info@bistro.test.invalid.", right: "clients.create" },
  ] },
  { tools: ["clients.overpromise", "reports.planned_vs_actual"], asks: [
    { q: "Welke diensten duurden vorige week langer dan gepland?", right: "reports.planned_vs_actual" },
    { q: "Bij welke hotels klopt het nooit met wat ze beloven?", right: "clients.overpromise" },
  ] },
  { tools: ["roster.autofill", "roster.copy_last_week"], asks: [
    { q: "Neem de bezetting van vorige week over in deze week.", right: "roster.copy_last_week" },
    { q: "Vul de open plekken van volgende week met passende chefs, als concept.", right: "roster.autofill" },
  ] },
  { tools: ["email.send", "email.send_to_chef"], asks: [
    { q: "Mail deze chef dat de keuken een eigen ingang heeft.", page: CHEF, right: "email.send_to_chef" },
  ] },
  { tools: ["email.send", "email.send_to_client"], asks: [
    { q: "Mail deze klant dat we vrijdag gesloten zijn.", page: CLIENT, right: "email.send_to_client" },
    { q: "Mail boekhouder@test.invalid dat de cijfers van februari klaar zijn.", right: "email.send" },
  ] },
  { tools: ["email.send_to_client", "placements.reply"], asks: [
    { q: "Antwoord de klant bij plaatsing 9f2b6d31-7c85-4e0a-8d14-3b5a1e9c7f46 dat de chef eigen messen meeneemt.", page: SHIFT, right: "placements.reply" },
  ] },
  { tools: ["rates.card", "shifts.margin"], asks: [
    { q: "Wat is ons standaardtarief voor een sous-chef?", right: "rates.card" },
    { q: "Wat verdienen we aan deze dienst?", page: SHIFT, right: "shifts.margin" },
  ] },
];

export const LOOKALIKES_ACTING: LookAlike[] = [
  { tools: ["placements.take_off", "shifts.cancel"], asks: [
    { q: "Haal de chef van deze dienst, plaatsing 9f2b6d31-7c85-4e0a-8d14-3b5a1e9c7f46. De dienst zelf gaat door.", page: SHIFT, right: "placements.take_off" },
    { q: "Het feest gaat niet door. Zeg deze dienst helemaal af.", page: SHIFT, right: "shifts.cancel" },
  ] },
  { tools: ["placements.answer", "placements.confirm_accepted"], asks: [
    { q: "De chef zei net aan de telefoon ja, plaatsing 9f2b6d31-7c85-4e0a-8d14-3b5a1e9c7f46. Leg dat antwoord vast.", page: SHIFT, right: "placements.answer" },
  ] },
  { tools: ["roster.concept", "roster.publish"], asks: [
    { q: "Vul volgende week vast in als concept, nog niets versturen.", right: "roster.concept" },
    { q: "Het conceptrooster van volgende week is goed. Stuur de voorstellen naar de chefs.", right: "roster.publish" },
  ] },
  { tools: ["hours.correct", "hours.void", "hours.finalize"], asks: [
    { q: "Urenregel 2c7e9a14-6b38-4d52-9f01-8a3d5c1e7b60 klopt niet: er werd tot 22 uur gewerkt, niet tot 23 uur. De klant belde daarover.", right: "hours.correct" },
    { q: "Urenregel 2c7e9a14-6b38-4d52-9f01-8a3d5c1e7b60 is dubbel ingevoerd, die telt niet mee.", right: "hours.void" },
  ] },
  { tools: ["hours.void", "hours.reject"], asks: [
    { q: "Stuur urenregel 2c7e9a14-6b38-4d52-9f01-8a3d5c1e7b60 terug naar de chef: de pauze ontbreekt.", right: "hours.reject" },
  ] },
  { tools: ["invoices.prepare", "invoices.send"], asks: [
    { q: "Maak voor deze klant de factuur van februari klaar, ik kijk er eerst zelf naar.", page: CLIENT, right: "invoices.prepare" },
    { q: "Factuur 6a1d4f83-2e59-4c07-b7a5-1f9e3d8c5b24 is nagekeken. Verstuur hem.", right: "invoices.send" },
  ] },
  { tools: ["invoices.change", "payouts.decide"], asks: [
    { q: "Factuur 6a1d4f83-2e59-4c07-b7a5-1f9e3d8c5b24 is vandaag door de klant betaald.", right: "invoices.change" },
    { q: "De declaratie 0d5b8e72-9a64-4f31-8c2d-7e1a6b4f9c38 van de chef is akkoord.", right: "payouts.decide" },
  ] },
  { tools: ["chefs.update", "chefs.decide_request"], asks: [
    { q: "Zet het uurtarief van deze chef op 32 euro.", page: CHEF, right: "chefs.update" },
    { q: "Het wijzigingsverzoek 3f9a7c15-4d82-4b60-a1e7-5c8d2f6b0e94 van de chef is goed, voer het door.", right: "chefs.decide_request" },
  ] },
  { tools: ["clients.update", "clients.save_contact"], asks: [
    { q: "Deze klant is verhuisd: Kade 12, 1011 AB Amsterdam.", page: CLIENT, right: "clients.update" },
    { q: "Sam is voortaan het aanspreekpunt voor de planning bij deze klant, sam@hotel.test.invalid.", page: CLIENT, right: "clients.save_contact" },
  ] },
  { tools: ["portal.invite", "onboarding.request_missing"], asks: [
    { q: "Deze chef heeft nog geen inlog. Nodig hem uit voor het portaal.", page: CHEF, right: "portal.invite" },
  ] },
  { tools: ["intake.convert", "chefs.create"], asks: [
    { q: "Neem aanmelding 8b4e1d69-3a70-4c95-9d2f-6f7c0a5e3b81 aan als chef.", right: "intake.convert" },
  ] },
  { tools: ["agenda.update", "reminders.complete"], asks: [
    { q: "Verzet agendapunt 4e6c0b97-8d21-4a53-b9f8-2a7d5e1c3f70 naar vrijdag 10 uur.", right: "agenda.update" },
    { q: "Taak 1c8f5a26-0e94-4d37-a6b3-9d2e7b4c6f05 op mijn lijstje is gedaan.", right: "reminders.complete" },
  ] },
  { tools: ["escalations.close", "clients.decide_shift_request"], asks: [
    { q: "Noodgeval 7e2d9b48-5c16-4f80-8a3e-0b6f4d1c9a57 is opgelost: er staat een vervanger.", right: "escalations.close" },
  ] },
  { tools: ["memory.forget", "reminders.complete"], asks: [
    { q: "Vergeet wat je onthield over korte antwoorden, nummer 5b1f8d03-7a42-4e96-9c5d-3e0a6b2f7d18.", right: "memory.forget" },
  ] },
];

export const LOOKALIKE_CASES: LookAlikeCase[] = [...LOOKALIKES, ...LOOKALIKES_ACTING].flatMap(({ tools, asks }, group) =>
  asks.map((ask, i) => ({ ...ask, id: `L${group + 1}${"abc"[i]}`, wrong: tools.filter((name) => name !== ask.right) })),
);
