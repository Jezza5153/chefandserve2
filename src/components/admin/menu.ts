import type { IconName } from "@/components/admin/icons";

export type MenuItem = {
  label: string;
  href: string;
  /**
   * The right the page itself asks for with `requirePermission`, so nobody gets a link that
   * sends them away again. `null`: the page is open to every colleague.
   */
  right: string | null;
  icon: IconName;
  /** What else staff call this page. The search looks here too. */
  words: string;
};
export type MenuGroup = { key: string; label: string; items: MenuItem[] };

/** Holds the keys of the groups somebody closed, joined with a dot. */
export const CLOSED_GROUPS_COOKIE = "cs_menu_closed";

/** Every office page that is not reached from another one, in the order of a working day. */
const MENU: MenuGroup[] = [
  {
    key: "vandaag",
    label: "Vandaag",
    items: [
      { label: "Vandaag", href: "/admin/business", right: "cockpit.read", icon: "dashboard", words: "dashboard overzicht start home cockpit" },
      { label: "Spoed", href: "/admin/business/spoed", right: "shifts.write", icon: "alert-triangle", words: "spoeddienst dringend haast vandaag nodig" },
      { label: "Assistent", href: "/admin/assistant", right: "assistant.use", icon: "sparkles", words: "ai chat hulp vraag" },
    ],
  },
  {
    key: "planning",
    label: "Planning",
    items: [
      { label: "Planning", href: "/admin/planning", right: "planning.read", icon: "calendar", words: "vullen bevestigen openstaand voorstel vervanging ziek afmelding verzuim uitval" },
      { label: "Rooster", href: "/admin/business/roster", right: "roster.read", icon: "calendar-days", words: "wie werkt vandaag morgen dag week maand" },
      { label: "Planbord", href: "/admin/business/roster/planbord", right: "shifts.write", icon: "copy", words: "slepen indelen bord" },
      { label: "Agenda", href: "/admin/business/agenda", right: "cockpit.read", icon: "clock", words: "afspraken beloftes kalender" },
      { label: "Diensten", href: "/admin/business/shifts", right: "shifts.read", icon: "list", words: "shifts nieuwe dienst aanmaken annuleren" },
      { label: "Vaste diensten", href: "/admin/business/templates", right: "templates.write", icon: "refresh-cw", words: "templates sjablonen sjabloon herhalen terugkerend kopiëren shifts" },
    ],
  },
  {
    key: "mensen",
    label: "Mensen",
    items: [
      { label: "Chefs", href: "/admin/business/chefs", right: "chefs.read", icon: "users", words: "koks personeel profiel documenten contracten paspoort vog zzpers beschikbaarheid" },
      { label: "Documenten te controleren", href: "/admin/business/chefs/documenten", right: "chefs.write", icon: "upload", words: "papieren paspoort vog certificaten nakijken goedkeuren afkeuren verlopen verloopt" },
      { label: "Klanten", href: "/admin/business/clients", right: "clients.write", icon: "building", words: "hotels restaurants opdrachtgevers contactpersonen" },
      { label: "Contactpersonen", href: "/admin/business/clients/contacten", right: "clients.write", icon: "user-round", words: "contactpersoon contacten klanten wie krijgt welke mail" },
    ],
  },
  {
    key: "geld",
    label: "Uren & geld",
    items: [
      { label: "Uren", href: "/admin/business/hours", right: "hours.read", icon: "clock", words: "uur urenstaat urenstaten werkuren keuren goedkeuren gewerkt" },
      { label: "Facturen", href: "/admin/business/invoices", right: "invoices.read", icon: "banknote", words: "factuur factureren rekeningen openstaand geld btw" },
      { label: "Payroll", href: "/admin/business/payroll", right: "payroll.read", icon: "wallet", words: "loon lonen salaris verloning payingit geld" },
      { label: "Zzp-facturen", href: "/admin/business/chef-invoices", right: "cockpit.read", icon: "banknote", words: "factuur facturen zzpers freelance chefs rekeningen geld" },
      { label: "Betalingen", href: "/admin/business/betalingen", right: "payroll.read", icon: "wallet", words: "uitbetalen uitbetaling chefs betalen sepa bank overmaken geld" },
      { label: "Vakantie & declaraties", href: "/admin/business/chef-requests", right: "chefs.write", icon: "gift", words: "verlof vrij onkosten reiskosten declareren bonnen bonnetjes kilometers kilometervergoeding parkeren verzoeken vakantiegeld" },
    ],
  },
  {
    key: "berichten",
    label: "Berichten",
    items: [
      { label: "Berichten", href: "/admin/business/berichten", right: "clients.read", icon: "message", words: "mail email e-mail gesprekken" },
      { label: "Inbox", href: "/admin/business/inbox", right: "inbox.triage", icon: "inbox", words: "aanvragen aanvraag aanmeldingen sollicitaties nieuwe klant nieuwe chef wijzigen annuleren annulering" },
      { label: "Meldingen", href: "/admin/notifications", right: "notifications.read", icon: "bell", words: "notificaties bel ongelezen" },
      { label: "Groepsbericht", href: "/admin/business/chefs/bericht", right: "chefs.write", icon: "mail", words: "alle chefs mailen rondsturen" },
      { label: "Prikbord", href: "/admin/business/board", right: "board.write", icon: "message-circle", words: "nieuws aankondiging mededeling" },
    ],
  },
  {
    key: "inzicht",
    label: "Inzicht",
    items: [
      { label: "Analyse", href: "/admin/business/insights", right: "cockpit.read", icon: "bar-chart", words: "cijfers inzichten ranglijst omzet bezetting kpi" },
      { label: "Rapportage", href: "/admin/business/reporting", right: "cockpit.read", icon: "activity", words: "rapport cijfers omzet marge maand" },
      { label: "Afwijkingen", href: "/admin/business/overpromise", right: "clients.read", icon: "eye", words: "beloofd waargemaakt gepland werkelijk uitloop" },
    ],
  },
  {
    key: "instellingen",
    label: "Instellingen",
    items: [
      { label: "Bedrijfsinstellingen", href: "/admin/business/instellingen", right: "settings.write", icon: "settings", words: "bedrijf automatisch briefing" },
      { label: "Bedrijfsgegevens", href: "/admin/business/bedrijfsgegevens", right: "settings.write", icon: "building", words: "iban kvk btw rekeningnummer adres factuur" },
      { label: "Tarieven", href: "/admin/business/tarieven", right: "settings.write", icon: "banknote", words: "tarief prijzen prijs uurtarief functie" },
      { label: "Toeslagen", href: "/admin/business/toeslagen", right: "settings.write", icon: "plus-circle", words: "avond nacht weekend zondag feestdag" },
      { label: "Geld-aannames", href: "/admin/business/money-assumptions", right: "settings.write", icon: "info", words: "belasting btw loonheffing vakantiegeld percentages" },
      { label: "Herinneringen", href: "/admin/business/reminders", right: "reminders.write", icon: "bell", words: "automatisch mailen" },
      { label: "Formulieren", href: "/admin/business/forms", right: "forms.write", icon: "copy", words: "vragen intake onboarding" },
      { label: "Team", href: "/admin/business/team", right: "team.read", icon: "users", words: "collega's kantoor medewerkers uitnodigen rechten" },
      { label: "Mijn instellingen", href: "/admin/account/instellingen", right: "account.settings", icon: "user-round", words: "account voorkeuren meldingen" },
      { label: "Inloggen met 2FA", href: "/admin/account/2fa", right: "account.settings", icon: "shield-check", words: "twee-factor beveiliging authenticator code telefoon" },
      { label: "Wachtwoord wijzigen", href: "/admin/account/setup/password", right: null, icon: "shield-check", words: "inloggen account beveiliging" },
    ],
  },
  {
    // The technical side. Only a super_admin holds these rights.
    key: "systeem",
    label: "Systeem",
    items: [
      { label: "Systeem", href: "/admin/system", right: "system.read", icon: "dashboard", words: "overzicht verbruik kosten" },
      { label: "Systeemstatus", href: "/admin/system/health", right: "health.read", icon: "check-circle", words: "health storing werkt backup back-up" },
      { label: "Foutmeldingen", href: "/admin/system/errors", right: "errors.read", icon: "alert-triangle", words: "errors fouten storing" },
      { label: "Logboek", href: "/admin/system/audit", right: "audit.read", icon: "list", words: "audit log wie deed wat geschiedenis" },
      { label: "Gebruikers", href: "/admin/system/users", right: "users.read", icon: "users", words: "users accounts uitnodigen bekijk als" },
      { label: "Rollen", href: "/admin/system/roles", right: "roles.read", icon: "user-round", words: "roles rechten permissions" },
      { label: "Privacyverzoeken", href: "/admin/system/privacy-requests", right: "privacy.read", icon: "shield-check", words: "avg gdpr inzage verwijderen" },
      { label: "Bewaartermijnen", href: "/admin/system/retention", right: "retention.read", icon: "clock", words: "retentie avg opschonen verwijderen" },
      { label: "Mailboxen", href: "/admin/system/inboxen", right: "system.write", icon: "inbox", words: "inboxen toegang email e-mail" },
      { label: "Ontvangers van meldingen", href: "/admin/system/notifications", right: "notifications.routes", icon: "bell", words: "notificaties routes wie krijgt" },
      { label: "Mailvoorbeelden", href: "/admin/system/emails", right: "emails.read", icon: "mail", words: "emails e-mails templates sjablonen" },
      { label: "Integraties", href: "/admin/business/integrations", right: "integrations.read", icon: "settings", words: "koppelingen" },
      { label: "Wachtrij", href: "/admin/business/integrations/outbox", right: "integrations.read", icon: "upload", words: "outbox integraties koppelingen mislukt opnieuw" },
      { label: "Webhooks", href: "/admin/system/webhooks", right: "webhooks.read", icon: "arrow-right", words: "koppelingen binnenkomend" },
    ],
  },
];

/** The menu of somebody with these rights. Without any right it is empty. */
export function menuFor(rights: ReadonlySet<string>): MenuGroup[] {
  if (rights.size === 0) return [];
  return MENU.map((group) => ({
    ...group,
    items: group.items.filter((item) => item.right === null || rights.has(item.right)),
  })).filter((group) => group.items.length > 0);
}

/** The menu item of the page somebody is on, or of the list that page belongs to. */
export function currentItem(groups: MenuGroup[], pathname: string): MenuItem | undefined {
  const above = (item: MenuItem) =>
    pathname === item.href ||
    // Every address starts with these two; they are pages of their own.
    (item.href !== "/admin/business" && item.href !== "/admin/system" && pathname.startsWith(`${item.href}/`));
  return groups
    .flatMap((group) => group.items)
    .filter(above)
    .sort((a, b) => b.href.length - a.href.length)[0];
}

/** The first four somebody may open stand in the bar on a phone. */
const TABS = [
  "/admin/business",
  "/admin/planning",
  "/admin/business/hours",
  "/admin/business/berichten",
  "/admin/business/inbox",
  "/admin/business/roster",
  "/admin/business/chefs",
  "/admin/business/shifts",
  "/admin/business/invoices",
  "/admin/business/clients",
];

export function phoneTabs(groups: MenuGroup[]): MenuItem[] {
  const rank = (item: MenuItem) => (TABS.includes(item.href) ? TABS.indexOf(item.href) : TABS.length);
  return groups
    .flatMap((group) => group.items)
    .filter((item) => item.right !== null)
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 4);
}

const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f'\u2019]/g, "").toLowerCase();
const split = (text: string) => plain(text).split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Pages for what somebody typed: first by the start of the name, then inside the name, then by
 * other words. Only when that finds nothing, a longer word also counts: "loonstrook" finds "loon".
 */
export function findPages(groups: MenuGroup[], query: string): MenuItem[] {
  const typed = split(query);
  if (typed.length === 0) return [];
  const every = (words: string[], fits: (word: string, part: string) => boolean) =>
    typed.every((part) => words.some((word) => fits(word, part)));
  const starts = (word: string, part: string) => word.startsWith(part);
  const rank = (item: MenuItem) => {
    const name = split(item.label);
    const all = [...name, ...split(item.words)];
    if (every(name, starts)) return 0;
    if (plain(item.label).includes(plain(query).trim())) return 1;
    if (every(all, starts)) return 2;
    return every(all, (word, part) => starts(word, part) || (word.length > 3 && part.startsWith(word))) ? 3 : 4;
  };
  const ranked = groups.flatMap((group) => group.items).map((item) => ({ item, rank: rank(item) }));
  const limit = ranked.some((found) => found.rank < 3) ? 2 : 3;
  return ranked
    .filter((found) => found.rank <= limit)
    .sort((a, b) => a.rank - b.rank)
    .map((found) => found.item);
}
