/**
 * What can be switched on and off, by the name a person knows it by. For who asks whether something works
 * ("staan de herinneringen aan?", "waarom kreeg deze klant geen mail?"). Only on or off: the value of any
 * other setting never comes out of here.
 */
import { getDailyBriefingConfig, getFlag, SETTING_KEYS } from "@/lib/business-settings";
import { env } from "@/lib/env";

type Key = Extract<keyof typeof env, `${string}_ENABLED`>;

const isOn = (key: keyof typeof env) => env[key] === "true";

const NAMES: Record<Key, string> = {
  AI_ENABLED: "Assistent",
  AI_WATCHDOG_ENABLED: "Waakhond: lang open diensten, stille chefs, lage beoordelingen",
  AI_MEMORY_MINING_ENABLED: "Dingen om te onthouden uit gesprekken voorstellen",
  AI_PREPLAN_ENABLED: "Conceptrooster voor de komende week",
  AI_READER_ENABLED: "Berichten en mails lezen en als dienst klaarzetten",
  AI_PREPARED_ENABLED: "Lijst 'Klaar voor jou'",
  AI_TOOL_SEARCH_ENABLED: "Assistent zoekt zelf op welke functie hij nodig heeft",
  AI_SHORTLIST_ACTIONS_ENABLED: "Knop 'Stel voor' bij voorgestelde chefs in de chat",
  REMINDERS_ENABLED: "Herinneringen volgens de ingestelde regels",
  KPI_FORECAST_ENABLED: "Vooruitblik bij de cijfers",
  CV_AI_PROFILING_ENABLED: "Cv lezen en profiel voorstellen",
  WEB_PUSH_ENABLED: "Pushberichten",
  CHEF_WHATSAPP_ENABLED: "WhatsApp aan chefs",
  BOARD_ENABLED: "Prikbord voor chefs",
  CHEF_OPEN_SHIFTS_ENABLED: "Chefs melden zich aan voor open diensten",
  EMERGENCY_CLAIM_ENABLED: "Chefs nemen een spoeddienst direct aan",
  OFFER_EXPIRY_SWEEP_ENABLED: "Melding als een chef niet op een voorstel antwoordt",
  INVOICE_REMINDERS_ENABLED: "Herinnering aan klanten over een factuur die te laat is",
  OFFICE_REMINDERS_ENABLED: "Herinnering aan kantoor over de eigen lijst en de agenda",
  NIGHTLY_CHECKS_ENABLED: "Nachtcontrole van uren, tarieven en facturen",
  HEALTH_ALERTS_ENABLED: "Alarm als een taak, de mail of de reservekopie stopt",
  CLIENT_TERMS_ENABLED: "Voorwaarden in het klantportaal",
  WAADI_NOTICE_ENABLED: "Mededeling over het in- en uitlenen van chefs",
  CLIENT_CANCEL_FEE_ENABLED: "Annuleringskosten tonen aan de klant",
  CLIENT_PORTAL_NEW_ENABLED: "Nieuw menu in het klantportaal",
  CLIENT_INVOICE_DETAILS_ENABLED: "Details van de factuur in het klantportaal",
  PORTAL_QUESTIONS_ENABLED: "Vaste vragen in de portalen",
  SHIFT_NEWS_CHEF_ENABLED: "Nieuws over een dienst aan de chef",
  SHIFT_NEWS_CLIENT_ENABLED: "Nieuws over een dienst aan de klant",
  HOURS_CORRECTION_NOTICE_ENABLED: "Bericht over gecorrigeerde uren",
  WORKING_TIME_HARDGATE_ENABLED: "Planning tegenhouden bij te weinig rust of te lange dagen",
  DOCUMENT_CHEF_MESSAGES_ENABLED: "Bericht aan een chef over een document dat is afgekeurd of verloopt",
  BULK_INVITE_ENABLED: "Meer chefs tegelijk uitnodigen voor het portaal",
  MATCHING_PREFS_ENABLED: "Passende chefs: eigen voorkeuren van de chef tellen mee",
  MATCHING_RELIABILITY_ENABLED: "Passende chefs: betrouwbaarheid telt mee",
  MATCHING_FAVORITES_ENABLED: "Passende chefs: favorieten van de klant tellen mee",
  MATCHING_TAGS_ENABLED: "Passende chefs: vaardigheden tellen mee",
  MATCHING_MARGIN_GUARD_ENABLED: "Passende chefs: waarschuwing bij een negatieve marge",
  REPLACEMENT_HANDOVER_ENABLED: "Een chef die vervangen is hoort dat die niet hoeft te gaan",
  SHIFT_SIGNALS_ENABLED: "Chefs melden onderweg, vertraagd of hulp nodig",
  EMERGENCY_MODE_ENABLED: "Noodgevallen op het dashboard",
  RATING_FOLLOWUP_ENABLED: "Lage beoordeling komt op de agenda",
  SHIFT_REMINDERS_ENABLED: "Herinnering aan chefs voor hun dienst",
  DND_DURING_SHIFT_ENABLED: "Niet storen tijdens een dienst",
  CLOCK_OUT_RECOVERY_ENABLED: "Chef direct na de dienst om de uren vragen",
  ARRIVAL_TRUST_ENABLED: "Melding als een chef in de buurt van de dienst is",
  MONEY_EXPLAINER_ENABLED: "Uitleg over bruto en netto voor chefs",
  COMPLIANCE_HARDGATE_ENABLED: "Voorstel tegenhouden als papieren of gegevens ontbreken",
  KLANT_BLACKLIST_GATE_ENABLED: "Voorstel tegenhouden als de klant de chef niet wil",
  CLOCKOUT_DIGEST_ENABLED: "Dagelijks overzicht van uren die langer duurden",
  I18N_ENABLED: "Chefportaal in het Engels",
};

/** With only the switch a run is a trial. With this one as well something goes out. */
const SENDS: Partial<Record<Key, keyof typeof env>> = {
  OFFER_EXPIRY_SWEEP_ENABLED: "OFFER_EXPIRY_SWEEP_SEND",
  SHIFT_REMINDERS_ENABLED: "SHIFT_REMINDERS_SEND",
  INVOICE_REMINDERS_ENABLED: "INVOICE_REMINDERS_SEND",
  OFFICE_REMINDERS_ENABLED: "OFFICE_REMINDERS_SEND",
};
/** Only the background service reads these. It has settings of its own, which the site cannot see. */
const ELSEWHERE: ReadonlySet<Key> = new Set(["REMINDERS_ENABLED", "CLOCK_OUT_RECOVERY_ENABLED"]);

export type Switches = { on: string[]; trial: string[]; off: string[]; notVisibleHere: string[] };

export async function listSwitches(): Promise<Switches> {
  const all: Switches = { on: [], trial: [], off: [], notVisibleHere: [] };
  for (const [key, name] of Object.entries(NAMES) as [Key, string][]) {
    const send = SENDS[key];
    if (ELSEWHERE.has(key)) all.notVisibleHere.push(name);
    else if (!isOn(key)) all.off.push(name);
    else (send && !isOn(send) ? all.trial : all.on).push(name);
  }
  const [hours, availability, briefing] = await Promise.all([
    getFlag(SETTING_KEYS.hoursReminders),
    getFlag(SETTING_KEYS.availabilityReminders),
    getDailyBriefingConfig(),
  ]);
  for (const [name, on] of [
    ["Herinneren aan openstaande uren", hours],
    ["Chefs vragen naar hun beschikbaarheid", availability],
    ["Dagstart in de ochtend", briefing.enabled],
  ] as const) {
    (on ? all.on : all.off).push(name);
  }
  return all;
}

/** Is this one on, and does it really send? For who explains why somebody heard nothing. */
export function switchedOff(key: Key): string | null {
  const send = SENDS[key];
  return isOn(key) && (!send || isOn(send)) ? null : NAMES[key];
}
