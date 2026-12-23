/**
 * Who hears what about a shift. `SHIFT_NEWS` says for every event who hears it and along which
 * way, `TEXT` says in which words. An event or a reader without words does not compile.
 *
 * Call `tellShiftNews` after the commit. It never throws: the change stands, also when a mail does
 * not get out. Show its report to the person who pressed the button, with `newsInWords`.
 *
 * What a client reads holds no reason and nothing about why a chef does not come. What a chef
 * reads holds nothing a client said about them.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { ReactElement } from "react";

import { ShiftCancelledByChefAdminEmail } from "@/emails/ShiftCancelledByChefAdminEmail";
import { ShiftCancelledByChefClientEmail } from "@/emails/ShiftCancelledByChefClientEmail";
import { ShiftNewsEmail } from "@/emails/ShiftNewsEmail";
import { COMPANY_RULES } from "@/lib/company-rules";
import { db } from "@/lib/db/client";
import { chefs, clients, placements, roles, shifts, userRoles, users } from "@/lib/db/schema";
import { recipientsForClient } from "@/lib/domain/client-recipients";
import { answerBefore } from "@/lib/domain/offer-deadline";
import { changedTerms, changesForClient, termsFor, termsInWords, type ShiftTerms } from "@/lib/domain/shift-changes";
import { formatDutchDateTime, formatDutchTime } from "@/lib/dutch-time";
import { formatShiftWhen, officeContact, sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { notifyUser, recordEmailMessage } from "@/lib/integrations";
import { formatShiftRole } from "@/lib/labels";
import { officeUserIds, recipientsFor, whoWants } from "@/lib/notifications";
import { computeEffectivePermissionSet } from "@/lib/permissions";

/* ----- who, and along which way ------------------------------------------------ */

/** A chef who was asked, a chef who said yes, the client, everybody in the office who may plan. */
type Reader = "asked" | "onShift" | "client" | "office";
type Way = {
  /** A push only goes along with a bell. */
  by: "mail" | "bell" | "push";
  /** Only while this switch is on. */
  behind?: "SHIFT_NEWS_CHEF_ENABLED" | "SHIFT_NEWS_CLIENT_ENABLED" | "REPLACEMENT_HANDOVER_ENABLED";
  /** Only when the shift starts within a day, and is not over. */
  soon?: true;
};

const mail: Way = { by: "mail" };
const bell: Way = { by: "bell" };
const push: Way = { by: "push" };
const behind = (name: NonNullable<Way["behind"]>, ...ways: Way[]): Way[] => ways.map((way) => ({ ...way, behind: name }));
const newForChefs = (...ways: Way[]) => behind("SHIFT_NEWS_CHEF_ENABLED", ...ways);
const newForClients = (...ways: Way[]) => behind("SHIFT_NEWS_CLIENT_ENABLED", ...ways);

/** Nobody else hears it. A draft, and a chef who had already dropped out, never do. */
export const SHIFT_NEWS = {
  chef_says_yes: { office: [bell, { ...push, soon: true }] },
  chef_says_no: { office: [bell, { ...push, soon: true }] },
  /** After a yes. */
  chef_cancels: { client: [mail, bell], office: [mail, bell, push] },
  /** The office takes a chef off who had said yes. */
  chef_off: {
    onShift: [...behind("REPLACEMENT_HANDOVER_ENABLED", bell, push), ...newForChefs(mail)],
    client: newForClients(mail, bell),
  },
  /** The office takes a chef off who had only been asked. */
  offer_withdrawn: { asked: newForChefs(mail, bell) },
  chef_no_show: { client: newForClients(mail, bell) },
  shift_cancelled: {
    asked: [mail, bell],
    onShift: [mail, bell, ...newForChefs(push)],
    client: newForClients(mail, bell),
  },
  /** The client reads the outcome of the request: `decideShiftChangeRequest` sends that. */
  shift_cancelled_on_request: { asked: [mail, bell], onShift: [mail, bell, ...newForChefs(push)] },
  /** For a chef who was asked, and for one who said on the phone that the new shift is fine. */
  shift_changed: { asked: newForChefs(mail, bell), onShift: newForChefs(mail, bell) },
  /** A chef who had said yes has to answer again. */
  chef_asked_again: { onShift: newForChefs(mail, bell, push) },
  /** Not when the client asked for it: then `decideShiftChangeRequest` or `updateShift` sends the outcome. */
  shift_changed_client: { client: newForClients(mail, bell) },
  office_message_chef: { asked: newForChefs(bell, push), onShift: newForChefs(bell, push) },
  office_message_client: { client: newForClients(mail, bell) },
} satisfies Record<string, Partial<Record<Reader, Way[]>>>;

export type ShiftNewsEvent = keyof typeof SHIFT_NEWS;

/** When the shift is over, nobody needs to stay away or to come at another time, and no replacement comes. */
const ONLY_BEFORE_THE_END: ShiftNewsEvent[] = [
  "chef_off",
  "offer_withdrawn",
  "chef_no_show",
  "shift_changed",
  "chef_asked_again",
  "shift_changed_client",
];

/** Which reader a chef with this status is. Null: hears nothing about the shift. */
function readerWith(status: string | undefined): "asked" | "onShift" | null {
  if (status === "proposed") return "asked";
  return ["accepted", "confirmed", "completed"].includes(status ?? "") ? "onShift" : null;
}

/** What it is when the office takes a chef with this status off the shift. Null: no news. */
export function takenOffNews(status: string, noShow = false): ShiftNewsEvent | null {
  const reader = readerWith(status);
  if (reader === "asked") return "offer_withdrawn";
  return reader === "onShift" ? (noShow ? "chef_no_show" : "chef_off") : null;
}

/** The ways that are open now, for a chef with this status or for the client. */
export function openWays(
  event: ShiftNewsEvent,
  to: { chefWas: string } | "client" | "office",
  shift: { startsAt: Date; endsAt: Date },
): Way["by"][] {
  if (isPointless(event, shift)) return [];
  const reader = typeof to === "string" ? to : readerWith(to.chefWas);
  const soon = shift.startsAt.getTime() - Date.now() <= 24 * 3_600_000 && !isOver(shift);
  return waysOf(event, reader)
    .filter((way) => (!way.behind || env[way.behind] === "true") && (!way.soon || soon))
    .map((way) => way.by);
}

const waysOf = (event: ShiftNewsEvent, reader: Reader | null): Way[] =>
  (reader && (SHIFT_NEWS[event] as Partial<Record<Reader, Way[]>>)[reader]) || [];
const isOver = (shift: { endsAt: Date }) => shift.endsAt <= new Date();
const isPointless = (event: ShiftNewsEvent, shift: { endsAt: Date }) =>
  ONLY_BEFORE_THE_END.includes(event) && isOver(shift);

/* ----- in which words ----------------------------------------------------------- */

/** "zaterdag 12 juni, 17:00–01:00": without the year, for a bell. */
export function shortWhen(shift: { startsAt: Date; endsAt: Date }): string {
  const start = formatDutchDateTime(shift.startsAt, { weekday: "long", day: "numeric", month: "long" });
  return `${start}–${formatDutchTime(shift.endsAt)}`;
}

type ForAll = {
  shiftId: string;
  role: string;
  company: string;
  /** "zaterdag 12 juni 2027, 17:00–01:00" */
  when: string;
  /** See `shortWhen`. */
  short: string;
  shiftStatus: string;
  /** What is different for this reader, a sentence each: "Tijd: was …, wordt ….". */
  changes: string[];
};
type ForClient = ForAll & {
  contactName: string | null;
  chefName: string;
  hoursUntil: number;
  message: string;
  askedAgain: boolean;
};
type ForAskedChef = ForAll & {
  firstName: string;
  placementId: string;
  /** Until when the chef can say yes: "donderdag 1 juli 14:00". */
  answerBefore: string;
};
type ForChef = ForAskedChef & { reason: string | null };
type ForOffice = ForAll & { chefName: string; hoursUntil: number; reason: string | null; clientMailed: boolean };
type Known = { asked: ForAskedChef; onShift: ForChef; client: ForClient; office: ForOffice };

type NewsText = {
  /** `notifications.type` */
  type: string;
  title: string;
  body: string;
  /** What the phone shows when `body` is not for a locked screen. */
  push?: string;
  url: string;
  mail?: { subject: string; react: ReactElement; template?: string; eventKey?: string };
};
type Words = {
  [E in ShiftNewsEvent]: { [R in keyof (typeof SHIFT_NEWS)[E] & Reader]: (n: Known[R]) => NewsText };
};

const appUrl = (path: string) => `${env.NEXT_PUBLIC_APP_URL}${path}`;
const officePage = (n: ForAll) => `/admin/business/shifts/${n.shiftId}`;
const clientPage = (n: ForAll) => `/client/shifts/${n.shiftId}`;
const NEXT_TIME = "Wij nemen contact op zodra er een nieuwe dienst is die bij je past.";

function whoToCall(): string {
  const { phone, email } = officeContact();
  return phone ? `Vragen? Bel kantoor: ${phone}.` : `Vragen? Mail ${email}.`;
}

function untilStart(hoursUntil: number): string {
  const hours = Math.round(hoursUntil);
  if (hoursUntil <= 0) return "De dienst is al begonnen.";
  return hours < 1 ? "De dienst begint binnen een uur." : `Nog ${hours} uur tot de start.`;
}

/** For a client whose shift changed after a chef had said yes to it. */
export const CHEF_ASKED_AGAIN = "We vragen nog aan de chef of dit ook past. Daarna volgt de bevestiging.";

const greetClient = (n: ForClient) => (n.contactName ? `Hallo ${n.contactName.split(" ")[0]},` : `Hallo ${n.company},`);

/** Never why: that is between the chef and the office. */
function chefMissing(n: ForClient): NewsText {
  const searching = n.shiftStatus === "open";
  const enough = n.shiftStatus === "filled" ? "Er staan genoeg andere chefs op deze dienst." : "";
  return {
    type: "chef_unavailable",
    title: "Chef niet meer beschikbaar",
    body: `Een chef voor de dienst van ${n.short} is niet meer beschikbaar. ${searching ? "We zoeken meteen een vervanger." : enough}`.trim(),
    url: clientPage(n),
    mail: {
      subject: `Chef niet meer beschikbaar: ${n.when}`,
      react: ShiftNewsEmail({
        title: "Een chef is niet meer beschikbaar",
        greeting: greetClient(n),
        lines: [
          `Een chef voor uw dienst op ${n.when} is niet meer beschikbaar.`,
          `${searching ? COMPANY_RULES.replacement.text : enough} In het portaal ziet u hoe het ervoor staat.`.trim(),
        ],
        button: { label: "Bekijk dienst", href: appUrl(clientPage(n)) },
      }),
    },
  };
}

const offToAskedChef = (n: ForAskedChef): NewsText => ({
  type: "shift_cancelled",
  title: `Dienst bij ${n.company} gaat niet door`,
  body: `${n.when}. Je hoeft niets te doen.`,
  url: "/chef/shifts",
  mail: {
    subject: `Deze dienst gaat niet door: ${n.role} bij ${n.company}`,
    eventKey: "shift_cancelled",
    react: ShiftNewsEmail({
      title: "Deze dienst gaat niet door",
      greeting: `Beste ${n.firstName},`,
      lines: [
        `We vroegen je voor de dienst op ${n.when} bij ${n.company}.`,
        "Deze dienst gaat niet door. Je hoeft niets te doen.",
        NEXT_TIME,
      ],
    }),
  },
});

const offToChef = (n: ForChef): NewsText => ({
  type: "shift_cancelled",
  title: `Shift geannuleerd bij ${n.company}`,
  body: n.when,
  url: "/chef/shifts",
  mail: {
    subject: `Shift geannuleerd: ${n.role} bij ${n.company}`,
    eventKey: "shift_cancelled",
    react: ShiftNewsEmail({
      title: "Shift geannuleerd",
      greeting: `Beste ${n.firstName},`,
      lines: [
        `De shift op ${n.when} bij ${n.company} is geannuleerd.`,
        ...(n.reason ? [`Reden: ${n.reason}`] : []),
        `Onze excuses voor het ongemak. ${NEXT_TIME}`,
      ],
    }),
  },
});

const chefPage = (n: ForAskedChef) => `/chef/shifts/${n.placementId}`;

/** An offer that is still open: the same question, about other times or another place. */
const changedForAskedChef = (n: ForAskedChef): NewsText => ({
  type: "shift_changed",
  title: `Voorstel gewijzigd bij ${n.company}`,
  body: `${n.short}. Kijk of dit je ook past en geef antwoord.`,
  url: chefPage(n),
  mail: {
    subject: `Voorstel gewijzigd: ${n.role} bij ${n.company}`,
    react: ShiftNewsEmail({
      title: "Dit voorstel is gewijzigd",
      greeting: `Beste ${n.firstName},`,
      lines: [
        `We vroegen je voor een dienst bij ${n.company}. Dit is er anders:`,
        ...n.changes,
        `Past dit je? Geef antwoord voor ${n.answerBefore}. Een antwoord op het oude voorstel telt niet.`,
      ],
      button: { label: "Bekijk en geef antwoord", href: appUrl(chefPage(n)) },
    }),
  },
});

/** Not what it says: the phone may be on a table in a kitchen. */
const messageToChef = (n: ForAskedChef): NewsText => ({
  type: "office_message",
  title: "Nieuw bericht van Chef & Serve",
  body: `Over de dienst bij ${n.company}, ${n.short}. Open de dienst om het te lezen.`,
  url: `/chef/shifts/${n.placementId}`,
});

const TEXT: Words = {
  chef_says_yes: {
    office: (n) => ({
      type: "offer_accepted",
      title: `${n.chefName} zegt ja: ${n.role} bij ${n.company}`,
      body: `${n.short}. Bevestig de plaatsing om de dienst vast te zetten.`,
      url: officePage(n),
    }),
  },
  chef_says_no: {
    office: (n) => {
      // An old offer can still get a no.
      const next = n.shiftStatus === "open" && n.hoursUntil > 0 ? " Stel een andere chef voor." : "";
      return {
        type: "offer_declined",
        title: `${n.chefName} zegt nee: ${n.role} bij ${n.company}`,
        body: `${n.short}. ${n.reason ? `Reden: ${n.reason}.` : "Geen reden gekozen."}${next}`,
        push: `${n.short}.${next}`,
        url: officePage(n),
      };
    },
  },
  chef_cancels: {
    client: (n) => ({
      type: "shift_cancelled_by_chef",
      title: `${n.chefName} is verhinderd`,
      body: `Dienst op ${n.short}. Chef & Serve zoekt vervanging.`,
      url: clientPage(n),
      mail: {
        subject: `Chef verhinderd: ${n.short}`,
        template: "ShiftCancelledByChefClientEmail",
        eventKey: "placement_chef_cancelled",
        react: ShiftCancelledByChefClientEmail({
          clientContactName: n.contactName,
          companyName: n.company,
          chefName: n.chefName,
          shiftWhen: n.short,
          hoursUntilShift: n.hoursUntil,
          hubUrl: appUrl(clientPage(n)),
        }),
      },
    }),
    office: (n) => {
      const isOpen = n.shiftStatus === "open";
      return {
        type: "shift_cancelled_by_chef",
        title: `${n.chefName} annuleert bij ${n.company}`,
        // No reason here: this is also what the phone shows.
        body: `${n.short}. ${untilStart(n.hoursUntil)} ${isOpen ? "De dienst staat open: zoek een vervanger." : ""}`.trim(),
        url: officePage(n),
        mail: {
          subject: `${n.hoursUntil < 24 ? "SPOED: " : ""}${n.chefName} annuleert bij ${n.company} (${n.short})`,
          template: "ShiftCancelledByChefAdminEmail",
          eventKey: "placement_chef_cancelled",
          react: ShiftCancelledByChefAdminEmail({
            chefName: n.chefName,
            clientName: n.company,
            shiftWhen: n.short,
            shiftRole: n.role,
            untilStart: untilStart(n.hoursUntil),
            reason: n.reason ?? "",
            isOpen,
            clientMailed: n.clientMailed,
            shiftUrl: appUrl(officePage(n)),
          }),
        },
      };
    },
  },
  chef_off: {
    onShift: (n) => ({
      type: "replacement_handover",
      title: "Je wordt niet meer verwacht: ga niet naar de locatie",
      body: `De shift bij ${n.company} (${n.short}) is voor jou geannuleerd. Ga er NIET heen. ${whoToCall()}`,
      url: "/chef/shifts",
      mail: {
        subject: `Je staat niet meer op deze dienst: ${n.role} bij ${n.company}`,
        react: ShiftNewsEmail({
          title: "Je staat niet meer op deze dienst",
          greeting: `Beste ${n.firstName},`,
          lines: [
            `De dienst op ${n.when} bij ${n.company} is voor jou geannuleerd. Ga er niet heen.`,
            `Klopt dit volgens jou niet? Neem dan meteen contact op met kantoor. ${NEXT_TIME}`,
          ],
        }),
      },
    }),
    client: chefMissing,
  },
  offer_withdrawn: {
    asked: (n) => ({
      type: "offer_withdrawn",
      title: `Voorstel bij ${n.company} is vervallen`,
      body: `${n.short}. Je hoeft niets te doen.`,
      url: "/chef/shifts",
      mail: {
        subject: `Voorstel vervallen: ${n.role} bij ${n.company}`,
        react: ShiftNewsEmail({
          title: "Dit voorstel is vervallen",
          greeting: `Beste ${n.firstName},`,
          lines: [
            `We vroegen je voor de dienst op ${n.when} bij ${n.company}. Dat voorstel is vervallen: je staat niet op deze dienst.`,
            `Je hoeft niets te doen. ${NEXT_TIME}`,
          ],
        }),
      },
    }),
  },
  chef_no_show: { client: chefMissing },
  shift_cancelled: {
    asked: offToAskedChef,
    onShift: offToChef,
    client: (n) => ({
      type: "shift_cancelled",
      title: "Je dienst gaat niet door",
      body: `${n.role}, ${n.short}. Klopt dit niet? Neem contact met ons op.`,
      url: clientPage(n),
      mail: {
        subject: `Uw dienst gaat niet door: ${n.role}, ${n.when}`,
        react: ShiftNewsEmail({
          title: "Uw dienst gaat niet door",
          greeting: greetClient(n),
          lines: [
            `De dienst op ${n.when} (${n.role}) gaat niet door. Er komt dan geen chef.`,
            "Klopt dit volgens u niet, of heeft u toch iemand nodig? Neem dan contact met ons op.",
          ],
          button: { label: "Bekijk dienst", href: appUrl(clientPage(n)) },
        }),
      },
    }),
  },
  shift_cancelled_on_request: { asked: offToAskedChef, onShift: offToChef },
  shift_changed: {
    asked: changedForAskedChef,
    onShift: (n) => ({
      type: "shift_changed",
      title: `Je dienst bij ${n.company} is gewijzigd`,
      body: `${n.short}. ${n.changes.join(" ")}`.trim(),
      url: chefPage(n),
      mail: {
        subject: `Je dienst is gewijzigd: ${n.role} bij ${n.company}`,
        react: ShiftNewsEmail({
          title: "Je dienst is gewijzigd",
          greeting: `Beste ${n.firstName},`,
          lines: [
            `Zoals met je besproken is je dienst bij ${n.company} gewijzigd:`,
            ...n.changes,
            `Je hoeft niets te doen. Klopt dit niet? Neem dan meteen contact op met kantoor. ${whoToCall()}`,
          ],
          button: { label: "Bekijk dienst", href: appUrl(chefPage(n)) },
        }),
      },
    }),
  },
  chef_asked_again: {
    onShift: (n) => ({
      type: "shift_changed",
      title: `Dienst gewijzigd bij ${n.company}: kun je nog?`,
      body: `${n.short}. Je zei ja op de oude dienst. Geef opnieuw antwoord voor ${n.answerBefore}.`,
      push: `${n.short}. Open de dienst en geef opnieuw antwoord.`,
      url: chefPage(n),
      mail: {
        subject: `Dienst gewijzigd, kun je nog? ${n.role} bij ${n.company}`,
        react: ShiftNewsEmail({
          title: "Je dienst is gewijzigd: kun je nog?",
          greeting: `Beste ${n.firstName},`,
          lines: [
            `Je zei ja op een dienst bij ${n.company}. Dit is er anders:`,
            ...n.changes,
            `Laat voor ${n.answerBefore} weten of je zo ook kunt. Tot die tijd staat de dienst niet vast voor je, en in je agenda is hij onder voorbehoud.`,
            whoToCall(),
          ],
          button: { label: "Bekijk en geef antwoord", href: appUrl(chefPage(n)) },
        }),
      },
    }),
  },
  shift_changed_client: {
    client: (n) => ({
      type: "shift_changed",
      title: "Je dienst is gewijzigd",
      body: [...n.changes, ...(n.askedAgain ? [CHEF_ASKED_AGAIN] : [])].join(" "),
      url: clientPage(n),
      mail: {
        subject: `Uw dienst is gewijzigd: ${n.role}, ${n.when}`,
        react: ShiftNewsEmail({
          title: "Uw dienst is gewijzigd",
          greeting: greetClient(n),
          lines: [
            "Dit is er veranderd aan uw dienst:",
            ...n.changes,
            ...(n.askedAgain ? [CHEF_ASKED_AGAIN] : []),
            "Klopt dit volgens u niet? Neem dan contact met ons op.",
          ],
          button: { label: "Bekijk dienst", href: appUrl(clientPage(n)) },
        }),
      },
    }),
  },
  office_message_chef: { asked: messageToChef, onShift: messageToChef },
  office_message_client: {
    client: (n) => ({
      type: "office_message",
      title: "Nieuw bericht van Chef & Serve",
      body: `Over de dienst van ${n.short}. Open de dienst om het te lezen.`,
      url: clientPage(n),
      mail: {
        subject: `Bericht over uw dienst op ${n.when}`,
        react: ShiftNewsEmail({
          title: "Bericht over uw dienst",
          greeting: greetClient(n),
          lines: [`Over uw dienst op ${n.when}:`, ...n.message.split(/\n+/)],
          button: { label: "Bekijk en reageer", href: appUrl(clientPage(n)) },
        }),
      },
    }),
  },
};

/* ----- telling it ----------------------------------------------------------------- */

export type ShiftNewsFacts = {
  shiftId: string;
  /** The placements it is about, each with the status from before it happened. */
  placements?: { id: string; was: string }[];
  /** Why. For the office and for a chef who had said yes. A client never gets to see it. */
  reason?: string | null;
  /** What the office wrote to the client. */
  message?: string;
  /** The shift as it was. Each reader gets only what is different for them. */
  before?: ShiftTerms & { headcount: number };
  /** For the client: a chef who had said yes is asked again. */
  askedAgain?: boolean;
};

const NOT_TOLD = {
  off: "krijgt hiervan geen automatisch bericht",
  no_address: "geen mailadres bekend",
  no_login: "heeft geen login",
  failed: "het bericht is niet verstuurd",
  held_back: "mail naar buiten staat hier uit",
  not_on_shift: "staat niet (meer) op deze dienst",
  concept: "ziet een concept nog niet",
};
export type NotToldWhy = keyof typeof NOT_TOLD;
export const isNotToldWhy = (value: string): value is NotToldWhy => Object.hasOwn(NOT_TOLD, value);

/** `id`: the placement of a chef, or the client. "all": nobody could be looked up. */
type Person = { kind: "chef" | "client" | "all"; id: string; name: string };
/** Without the office: that hears by itself when it did not get something. */
export type ShiftNewsReport = { told: Person[]; notTold: (Person & { why: NotToldWhy })[] };

/** What was told in several steps, as one report. */
export const mergeNews = (...reports: ShiftNewsReport[]): ShiftNewsReport => ({
  told: reports.flatMap((r) => r.told),
  notTold: reports.flatMap((r) => r.notTold),
});

/** For the screen of the office and the summary of a tool. Empty when there was nobody to tell. */
export function newsInWords({ told, notTold }: ShiftNewsReport): string {
  return [
    told.length > 0 && `Bericht gestuurd aan ${told.map((p) => p.name).join(", ")}.`,
    notTold.length > 0 &&
      `Geen bericht gestuurd aan ${notTold.map((p) => `${p.name} (${NOT_TOLD[p.why]})`).join(", ")}. Bel zelf.`,
  ]
    .filter(Boolean)
    .join(" ");
}

export async function tellShiftNews(event: ShiftNewsEvent, facts: ShiftNewsFacts): Promise<ShiftNewsReport> {
  const report: ShiftNewsReport = { told: [], notTold: [] };
  try {
    await tellEverybody(event, facts, report);
  } catch (e) {
    console.error(`[shift-news] nobody could be told about ${event}:`, e);
    report.notTold.push({ kind: "all", id: facts.shiftId, name: "iedereen op deze dienst", why: "failed" });
  }
  return report;
}

async function tellEverybody(event: ShiftNewsEvent, facts: ShiftNewsFacts, report: ShiftNewsReport): Promise<void> {
  const [row] = await db
    .select({ shift: shifts, client: clients })
    .from(shifts)
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(eq(shifts.id, facts.shiftId));
  if (!row || isPointless(event, row.shift)) return;
  const { shift, client } = row;
  const was = new Map(facts.placements?.map((p) => [p.id, p.was]));
  const people =
    was.size === 0
      ? []
      : await db
          .select({
            placementId: placements.id,
            expiresAt: placements.expiresAt,
            ownRate: placements.chefRateCents,
            name: chefs.fullName,
            email: chefs.email,
            userId: chefs.userId,
          })
          .from(placements)
          .innerJoin(chefs, eq(chefs.id, placements.chefId))
          .where(inArray(placements.id, [...was.keys()]));

  const words: Partial<{ [R in Reader]: (n: Known[R]) => NewsText }> = TEXT[event];
  const reason = facts.reason?.trim() || null;
  const hoursUntil = (shift.startsAt.getTime() - Date.now()) / 3_600_000;
  const chefName = people[0]?.name ?? "";
  const forAll: ForAll = {
    shiftId: shift.id,
    role: formatShiftRole(shift.roleNeeded),
    company: client.companyName,
    when: formatShiftWhen(shift.startsAt, shift.endsAt),
    short: shortWhen(shift),
    shiftStatus: shift.status,
    changes: [],
  };
  const { before } = facts;
  const about =
    people.length === 1 && !event.startsWith("shift_cancelled")
      ? { entityType: "placement", entityId: people[0]!.placementId }
      : { entityType: "shift", entityId: shift.id };
  const note = (person: Person, why: NotToldWhy | null) =>
    why ? report.notTold.push({ ...person, why }) : report.told.push(person);

  for (const chef of people) {
    const person: Person = { kind: "chef", id: chef.placementId, name: chef.name };
    const status = was.get(chef.placementId);
    const reader = readerWith(status);
    if (!reader) {
      if (event === "office_message_chef") note(person, status === "draft" ? "concept" : "not_on_shift");
      continue;
    }
    if (waysOf(event, reader).length === 0) continue;
    const known: ForChef = {
      ...forAll,
      firstName: chef.name.split(" ")[0]!,
      placementId: chef.placementId,
      reason,
      answerBefore: answerBefore(chef.expiresAt, shift.startsAt),
      changes: before
        ? termsInWords(changedTerms(termsFor(before, chef.ownRate), termsFor(shift, chef.ownRate), client))
        : [],
    };
    note(
      person,
      await bring({
        event,
        ways: openWays(event, { chefWas: status! }, shift),
        text: () => (reader === "asked" ? words.asked!(known) : words.onShift!(known)),
        to: { userId: chef.userId, emails: async () => (chef.email ? [chef.email] : []) },
        about,
      }),
    );
  }

  // The client before the office: the mail to the office says whether the client knows.
  let clientMailed = false;
  if (waysOf(event, "client").length > 0) {
    // The page of the client leaves a concept out, so a message about one cannot be found there.
    const why = [...was.values()].includes("draft")
      ? "concept"
      : await bring({
          event,
          ways: openWays(event, "client", shift),
          text: () =>
            words.client!({
              ...forAll,
              contactName: client.contactName,
              chefName,
              hoursUntil,
              message: facts.message ?? "",
              askedAgain: facts.askedAgain === true,
              changes: before ? changesForClient(before, shift, client) : [],
            }),
          // "generic": a client cannot switch this off.
          to: { userId: client.userId, emails: () => recipientsForClient(client.id, "generic") },
          about,
        });
    clientMailed = why === null;
    note({ kind: "client", id: client.id, name: client.companyName }, why);
  }

  const toOffice = openWays(event, "office", shift);
  if (toOffice.length === 0) return;
  const text = words.office!({ ...forAll, chefName, hoursUntil, reason, clientMailed });
  if (toOffice.includes("mail")) {
    await sendNews(event, text, await recipientsFor("chef_submission_received"), about).catch((e) =>
      console.error(`[shift-news] office not mailed about ${event}:`, e),
    );
  }
  if (toOffice.includes("bell")) {
    for (const userId of await planners()) await ring(text, userId, toOffice.includes("push"), about);
  }
}

type About = { entityType: string; entityId: string };

/** To one chef or one client. Gives back why they do not know it now, or null when they do. */
async function bring(args: {
  event: ShiftNewsEvent;
  ways: Way["by"][];
  text: () => NewsText;
  to: { userId: string | null; emails: () => Promise<string[]> };
  about: About;
}): Promise<NotToldWhy | null> {
  const { event, ways, to, about } = args;
  if (ways.length === 0) return "off";
  try {
    const text = args.text();
    const rang = ways.includes("bell") && to.userId ? await ring(text, to.userId, ways.includes("push"), about) : false;
    // Somebody with only a bell sees it at the next login, so a mail that was due has to be there.
    if (ways.includes("mail")) return await sendNews(event, text, await to.emails(), about, to.userId);
    return rang ? null : to.userId ? "failed" : "no_login";
  } catch (e) {
    console.error(`[shift-news] ${event} failed for one person:`, e);
    return "failed";
  }
}

async function ring(text: NewsText, userId: string, push: boolean, about: About): Promise<boolean> {
  const { type, title, body, url: actionUrl } = text;
  return (await notifyUser({ userId, type, title, body, actionUrl, ...about, push: push && (text.push ?? true) })).ok;
}

async function sendNews(
  event: ShiftNewsEvent,
  text: NewsText,
  to: string[],
  about: About,
  userId?: string | null,
): Promise<NotToldWhy | null> {
  if (!text.mail) throw new Error(`no mail for ${event}`);
  if (to.length === 0) return "no_address";
  const { subject, react, template = "ShiftNewsEmail", eventKey = event } = text.mail;
  const subjectOf = { template, eventKey, ...about };
  const send = await sendEmail({ to, subject, react, about: subjectOf });
  if (send.ok) {
    for (const toEmail of to) {
      await recordEmailMessage({ providerMessageId: send.id, toEmail, userId: userId ?? undefined, ...subjectOf });
    }
  }
  if (send.diverted) return "held_back";
  return send.ok ? null : "failed";
}

/** Everybody in the office who may plan and has these messages on. Nobody has that right: whoever hears about shifts. */
async function planners(): Promise<string[]> {
  const rows = await db
    .select({ id: users.id, role: roles.key })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(and(eq(users.kind, "internal"), eq(users.status, "active")));
  const roleKeys = new Map<string, string[]>();
  for (const r of rows) roleKeys.set(r.id, [...(roleKeys.get(r.id) ?? []), r.role]);
  const ids: string[] = [];
  for (const [id, keys] of roleKeys) {
    if ((await computeEffectivePermissionSet(id, keys)).has("shifts.write")) ids.push(id);
  }
  return ids.length > 0 ? whoWants("shift_alert", ids) : officeUserIds("shift_alert");
}
