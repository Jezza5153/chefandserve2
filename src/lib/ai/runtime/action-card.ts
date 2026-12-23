/**
 * What somebody sees before approving an action of the assistant.
 *
 * Everything on the card that names a person, a shift, an amount or an address is read from the
 * database with the ids of the action. A name the model filled in is replaced by the real one,
 * also in what is carried out. Nothing found for an id: no card, and the model hears why. Text
 * that will be sent stands on the card in full.
 */
import { and, count, eq, gte, inArray, isNotNull, isNull, lt } from "drizzle-orm";

import { ownerAddress } from "@/lib/ai/actions/send-owner-email";
import { loadHoursReminderTarget, hoursDetailForAi } from "@/lib/ai/read-model/hours";
import { chefOnboardingStatus, missingFromChef, sweepChefOnboarding } from "@/lib/ai/read-model/onboarding";
import { listOwnerMemory } from "@/lib/ai/read-model/owner-memory";
import { listOwnerReminders } from "@/lib/ai/read-model/owner-reminders";
import { resolveAiActor } from "@/lib/ai/runtime/actor";
import { hashInput } from "@/lib/ai/runtime/confirm-token";
import { chefFields, clientFields, refusedText } from "@/lib/ai/tools/add-people";
import { daysFromToday, daysProblem, timeOffIn } from "@/lib/ai/tools/availability";
import { contactForm, type ContactInput } from "@/lib/ai/tools/client-contacts";
import { mustReadTime, showTime } from "@/lib/ai/tools/fields";
import { namesOf, readShiftChange } from "@/lib/ai/tools/shift-update";
import type { AnyTool } from "@/lib/ai/types";
import { chefChangeFieldLabel, formatChefChangeValue } from "@/lib/chef-profile-change-labels";
import { db } from "@/lib/db/client";
import {
  chefs,
  clients,
  clientShiftChangeRequests,
  inboxes,
  placements,
  profileChangeRequests,
  shifts,
  users,
} from "@/lib/db/schema";
import { bookedShifts, periodInWords } from "@/lib/domain/chef-availability";
import { CONTACT_ROLES, mailRoutes, routesOf, typedContact } from "@/lib/domain/client-contacts";
import { convertProblem, loadSubmission, REFUSED, refusalText, submissionName } from "@/lib/domain/conversions";
import { recipientsForClient, type ClientEmailEvent } from "@/lib/domain/client-recipients";
import { findSame, matchText, whyNotNew, type NewFields } from "@/lib/domain/new-people";
import { FOUND_US } from "@/lib/domain/origin-label";
import { chefsWhoCanLogIn, FIELD_LABELS } from "@/lib/domain/profile-data-requests";
import {
  clientDefaults,
  contactInWords,
  contactOnShift,
  flat,
  namesTown,
  ownContact,
  placeOfShift,
  whyNoAddress,
} from "@/lib/domain/shift-defaults";
import { openWays, takenOffNews, type ShiftNewsEvent } from "@/lib/domain/shift-news";
import { addDaysToKey, amsterdamDayKey, formatDutchDay, formatDutchTime, getAmsterdamWeekRange } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { formatChefRole, formatSegment, formatShiftRole } from "@/lib/labels";
import { getAmsterdamMonthGrid } from "@/lib/roster-format";
import { changedFields } from "@/lib/typed-fields";

export type ActionCard = {
  title: string;
  risk: "outbound" | "financial";
  lines: { label: string; value: string }[];
  /** Who gets a message, with the address. */
  recipients: string[];
  /** The whole text somebody else is going to read, or the note that is kept. */
  text?: string;
  warning?: string;
};

type Draft = Omit<ActionCard, "risk" | "recipients" | "lines"> & {
  lines?: [label: string, value: string | null | undefined][];
  recipients?: string[];
  /** Fields of the input that only hold a name, with the name from the database. */
  names?: Record<string, string>;
};
type Lines = NonNullable<Draft["lines"]>;

/** A reason in plain Dutch why there is nothing to approve. */
class NoCard extends Error {}

const FINAL = "Dit kun je niet terugdraaien.";
const NOTHING_SENT = "Niemand krijgt hiervan bericht.";

function when(start: Date, end: Date): string {
  const day = formatDutchDay(start, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return `${day}, ${formatDutchTime(start)} tot ${formatDutchTime(end)}`;
}

const mailTo = (name: string, address: string | null) => (address ? [`${name} <${address}>`] : []);
/** The mails of the assistant itself go in copy to the owner. */
async function ownerCopy(to: string[]): Promise<string[]> {
  const owner = await ownerAddress();
  return to.some((address) => address.toLowerCase() === owner.toLowerCase()) ? [] : [`Kopie: ${owner}`];
}

async function findChef(id: string) {
  const [chef] = await db
    .select({ name: chefs.fullName, email: chefs.email, userId: chefs.userId })
    .from(chefs)
    .where(eq(chefs.id, id))
    .limit(1);
  if (!chef) throw new NoCard("Deze chef bestaat niet (meer).");
  return chef;
}

async function findClient(id: string) {
  const [client] = await db.select({ name: clients.companyName }).from(clients).where(eq(clients.id, id)).limit(1);
  if (!client) throw new NoCard("Deze klant bestaat niet (meer).");
  return client;
}

async function clientMail(id: string, name: string, event: ClientEmailEvent): Promise<string[]> {
  return (await recipientsForClient(id, event)).map((address) => `${name} <${address}>`);
}

async function findShift(id: string) {
  const [row] = await db
    .select({ shift: shifts, client: clients.companyName, clientUserId: clients.userId })
    .from(shifts)
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(eq(shifts.id, id))
    .limit(1);
  if (!row) throw new NoCard("Deze dienst bestaat niet (meer).");
  const { shift, client, clientUserId } = row;
  const lines: Lines = [
    ["Klant", client],
    ["Dienst", `${formatShiftRole(shift.roleNeeded)}, ${when(shift.startsAt, shift.endsAt)}`],
    ["Plaats", shift.location ?? shift.city],
  ];
  return { shift, client, clientUserId, lines };
}

async function findPlacement(id: string) {
  const [placement] = await db
    .select({ chefId: placements.chefId, shiftId: placements.shiftId, status: placements.status })
    .from(placements)
    .where(eq(placements.id, id))
    .limit(1);
  if (!placement) throw new NoCard("Deze plaatsing bestaat niet (meer).");
  const chef = await findChef(placement.chefId);
  const { lines, ...rest } = await findShift(placement.shiftId);
  return { ...rest, status: placement.status, chef, lines: [["Chef", chef.name], ...lines] as Lines };
}

type OneShift = Pick<typeof shifts.$inferSelect, "clientId" | "startsAt" | "endsAt">;
type Reached = { name: string; email: string | null; userId: string | null };

/** How a chef with this status hears about it. Empty: not at all. */
function chefHears(event: ShiftNewsEvent, status: string, chef: Reached, shift: OneShift): string[] {
  const ways = openWays(event, { chefWas: status }, shift);
  return [
    ...(ways.includes("mail") ? mailTo(chef.name, chef.email) : []),
    ...(ways.includes("bell") && chef.userId ? [`${chef.name} (melding in de app)`] : []),
  ];
}

async function clientHears(event: ShiftNewsEvent, client: string, clientUserId: string | null, shift: OneShift): Promise<string[]> {
  const ways = openWays(event, "client", shift);
  return [
    ...(ways.includes("mail") ? await clientMail(shift.clientId, client, "generic") : []),
    ...(ways.includes("bell") && clientUserId ? [`${client} (melding in het portaal)`] : []),
  ];
}

/** Who gets a message about this placement when it goes through, and how. */
async function whoHears(
  event: ShiftNewsEvent,
  { status, chef, shift, client, clientUserId }: Awaited<ReturnType<typeof findPlacement>>,
): Promise<string[]> {
  return [
    ...chefHears(event, status, chef, shift),
    ...(status === "draft" ? [] : await clientHears(event, client, clientUserId, shift)),
  ];
}

async function findHours(id: string) {
  const [detail, target] = await Promise.all([hoursDetailForAi(id), loadHoursReminderTarget(id)]);
  if (!detail || !target) throw new NoCard("Deze urenregel bestaat niet (meer).");
  const { lines: shiftLines } = await findShift(target.shiftId);
  const lines: Lines = [["Chef", detail.chef], ...shiftLines, ["Gewerkt", detail.werkelijk]];
  const amounts: Lines = [
    ["Loonkosten", detail.loonkosten],
    ["Omzet", detail.omzet],
  ];
  return {
    detail,
    status: target.status,
    lines,
    amounts,
    chefMail: mailTo(target.chefFullName, target.chefEmail),
    clientMail: (event: ClientEmailEvent) => clientMail(target.clientId, target.clientCompanyName, event),
  };
}

const yesNo = (v: unknown) => (v ? "ja" : "nee");
const perHour = (v: unknown) => `${formatEuro(Number(v))} per uur`;
/** What can be set on a shift, in the order of the card. */
const SHIFT_FIELDS: [field: keyof typeof shifts.$inferSelect, label: string, show: (v: unknown) => string][] = [
  ["roleNeeded", "Rol", (v) => formatShiftRole(String(v))],
  ["headcount", "Aantal chefs", String],
  ["clientRateCents", "Tarief klant", perHour],
  ["chefRateCents", "Tarief chef", perHour],
  ["clientReference", "Ordernummer klant", String],
  ["city", "Stad", String],
  ["location", "Locatie", String],
  ["dressCode", "Kleding", String],
  ["languageRequired", "Taal", String],
  ["minExperience", "Ervaring", (v) => `minimaal ${v} jaar`],
  ["kitchenType", "Keuken", String],
  ["soloOrTeam", "Werkt", (v) => (v === "solo" ? "alleen" : "in een team")],
  ["serviceStyle", "Service", (v) => String(v).replace("_", " ")],
  ["parkingAvailable", "Parkeren", yesNo],
  ["mealIncluded", "Maaltijd", yesNo],
  ["startFlexible", "Starttijd mag schuiven", yesNo],
  ["notes", "Voor kantoor", String],
  ["chefVisibleNotes", "De chef leest", String],
];

/** What the model can fill in of a shift, as far as a card reads it by name. */
type ShiftInput = Partial<
  Record<"city" | "location" | "dressCode" | "clientReference" | "onsiteContactName" | "onsiteContactPhone", string>
>;

/** Read the way the tool itself reads it, so the card shows the time that is saved. */
function typedTime(text: string): Date {
  try {
    return mustReadTime(text);
  } catch (err) {
    throw new NoCard((err as Error).message);
  }
}

function validTimes(start: Date, end: Date): string {
  if (!(end.getTime() > start.getTime())) throw new NoCard("De begintijd en eindtijd kloppen niet.");
  return when(start, end);
}

/** A change a client asked for is approved by saving it, on the page that shows the request next to the shift. */
const approveOnPage = (shiftId: string, requestId: string) =>
  `Een wijziging keur je niet hier goed, maar op de pagina 'Dienst wijzigen': /admin/business/shifts/${shiftId}/bewerken?verzoek=${requestId}. Pas de dienst daar aan. Met opslaan is het verzoek akkoord, en de klant leest wat er is gewijzigd.`;

const day = (d: Date) => formatDutchDay(d, { weekday: "long", day: "numeric", month: "long" });

/** The same period the roster tools use, with its dates: "deze week" means another week on Monday. */
function rosterPeriod(period: "this_week" | "next_week" | "this_month" = "this_week") {
  const today = amsterdamDayKey(new Date());
  const range =
    period === "this_month"
      ? getAmsterdamMonthGrid(today)
      : getAmsterdamWeekRange(period === "next_week" ? addDaysToKey(today, 7) : today);
  return {
    startUtc: range.startUtc,
    endUtc: range.endUtc,
    label: { this_week: "deze week", next_week: "volgende week", this_month: "deze maand" }[period],
    dates: `${day(range.startUtc)} tot en met ${day(new Date(range.endUtc.getTime() - 1))}`,
  };
}

const listed = (names: string[]) => [...new Set(names)].sort().join(", ");

async function rosterConcept(period: ReturnType<typeof rosterPeriod>, title: string): Promise<Draft> {
  const [open] = await db
    .select({ n: count() })
    .from(shifts)
    .where(and(gte(shifts.startsAt, period.startUtc), lt(shifts.startsAt, period.endUtc), eq(shifts.status, "open")));
  if (!open?.n) throw new NoCard(`Er zijn ${period.label} geen open diensten.`);
  return {
    title,
    lines: [
      ["Periode", period.dates],
      ["Open diensten", String(open.n)],
    ],
    warning: `${NOTHING_SENT} Het worden concepten: bekijk ze op het planbord en publiceer ze daarna.`,
  };
}

async function profileChange(requestId: string, approve: boolean, notes?: string): Promise<Draft> {
  const [request] = await db.select().from(profileChangeRequests).where(eq(profileChangeRequests.id, requestId)).limit(1);
  if (!request) throw new NoCard("Dit wijzigingsverzoek bestaat niet (meer).");
  if (request.status !== "pending") throw new NoCard("Over dit wijzigingsverzoek is al beslist.");
  const chef = await findChef(request.chefId);
  return {
    title: approve ? "Wijziging in het profiel goedkeuren" : "Wijziging in het profiel afwijzen",
    lines: [
      ["Chef", chef.name],
      ["Wat", chefChangeFieldLabel(request.field)],
      ["Nu", formatChefChangeValue(request.field, request.currentValue)],
      ["Gevraagd", formatChefChangeValue(request.field, request.proposedValue)],
      ["Reden van de chef", request.reason],
    ],
    recipients: mailTo(chef.name, chef.email),
    text: notes,
  };
}

async function inboxAccess(inboxId: string, userEmail: string) {
  const [box] = await db.select().from(inboxes).where(eq(inboxes.id, inboxId)).limit(1);
  if (!box) throw new NoCard("Deze mailbox bestaat niet (meer).");
  const [user] = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.email, userEmail.trim().toLowerCase()))
    .limit(1);
  if (!user) throw new NoCard("Er is geen account met dit e-mailadres.");
  return [
    ["Mailbox", `${box.label} <${box.address}>`],
    ["Medewerker", user.name ? `${user.name} <${user.email}>` : user.email],
  ] as Lines;
}

/** Who a loose mail address belongs to, if we know. */
async function ownerOfAddress(address: string): Promise<string | null> {
  const to = address.trim().toLowerCase();
  const [chef] = await db.select({ name: chefs.fullName }).from(chefs).where(eq(chefs.email, to)).limit(1);
  if (chef) return `${chef.name} (chef)`;
  const [client] = await db.select({ name: clients.companyName }).from(clients).where(eq(clients.email, to)).limit(1);
  if (client) return `${client.name} (klant)`;
  const [user] = await db.select({ name: users.name }).from(users).where(eq(users.email, to)).limit(1);
  return user ? (user.name ?? "een account in dit systeem") : null;
}

type Mail = { subject: string; body: string };
const CHANNEL = { phone: "Telefoon", whatsapp: "WhatsApp", email: "E-mail", in_person: "Persoonlijk" };
const CONTACT_OUTCOME = {
  spoken: "gesproken",
  no_answer: "geen gehoor",
  callback_requested: "terugbellen gevraagd",
  note_only: "alleen een notitie",
};

const AFTER_READING = "De assistent heeft in dit gesprek tekst van anderen gelezen. Kijk of dit is wat je wilt.";

/** Stops here when these fields would add nobody, and says who was found. */
async function mayAdd(asked: NewFields, userId: string): Promise<void> {
  const { effectivePerms } = await resolveAiActor(userId);
  const refused = await whyNotNew(asked, effectivePerms);
  if (refused) throw new NoCard(refusedText(asked.kind, refused));
}
const INVITE_LATER = `${NOTHING_SENT} Uitnodigen voor het portaal doe je daarna.`;
const NOBODY_LIKE_IT =
  "Er staat nog niemand met deze naam, dit e-mailadres of dit telefoonnummer. Een naam die anders gespeld is vinden we niet: zoek bij twijfel eerst zelf.";

/** A contact on one line, or that there is nobody. */
const contactLine = (contact?: { name: string; title: string | null; email: string; phone: string | null }) =>
  contact ? [contact.name, contact.title, contact.email, contact.phone].filter(Boolean).join(" · ") : "niemand";

/**
 * One entry per tool that changes something. A tool without an entry cannot be approved.
 * `userId` is who asks.
 */
const CARDS = {
  "email.send": async (i: Mail & { to: string }): Promise<Draft> => {
    const known = await ownerOfAddress(i.to);
    return {
      title: "Mail versturen",
      lines: [
        ["Van dit adres", known ?? "onbekend in dit systeem"],
        ["Onderwerp", i.subject],
      ],
      recipients: [i.to, ...(await ownerCopy([i.to]))],
      text: i.body,
      warning: known ? undefined : "Dit adres staat niet in het systeem. Controleer of het klopt.",
    };
  },
  "email.send_to_client": async (i: Mail & { clientId: string }): Promise<Draft> => {
    const client = await findClient(i.clientId);
    const addresses = await recipientsForClient(i.clientId, "generic");
    if (addresses.length === 0) throw new NoCard(`Van ${client.name} is geen e-mailadres bekend.`);
    return {
      title: `Mail naar ${client.name}`,
      lines: [["Onderwerp", i.subject]],
      recipients: [...addresses.map((address) => `${client.name} <${address}>`), ...(await ownerCopy(addresses))],
      text: i.body,
      names: { clientName: client.name },
    };
  },
  "email.send_to_chef": async (i: Mail & { chefId: string }): Promise<Draft> => {
    const chef = await findChef(i.chefId);
    if (!chef.email) throw new NoCard(`Van ${chef.name} is geen e-mailadres bekend.`);
    return {
      title: `Mail naar ${chef.name}`,
      lines: [["Onderwerp", i.subject]],
      recipients: [...mailTo(chef.name, chef.email), ...(await ownerCopy([chef.email]))],
      text: i.body,
      names: { chefName: chef.name },
    };
  },
  "contacts.log": async (i: {
    targetType: "chef" | "client";
    targetId: string;
    channel: keyof typeof CHANNEL;
    outcome?: keyof typeof CONTACT_OUTCOME;
    note: string;
  }): Promise<Draft> => {
    const { name } = i.targetType === "chef" ? await findChef(i.targetId) : await findClient(i.targetId);
    return {
      title: `Contact vastleggen met ${name}`,
      lines: [
        ["Hoe", CHANNEL[i.channel]],
        ["Uitkomst", CONTACT_OUTCOME[i.outcome ?? "note_only"]],
      ],
      text: i.note,
      warning: NOTHING_SENT,
      names: { targetName: name },
    };
  },
  "placements.propose": async (i: { shiftId: string; chefId: string }): Promise<Draft> => {
    const chef = await findChef(i.chefId);
    const { shift, client, lines } = await findShift(i.shiftId);
    return {
      title: `${chef.name} voorstellen`,
      lines: [["Chef", chef.name], ...lines],
      recipients: [...mailTo(chef.name, chef.email), ...(await clientMail(shift.clientId, client, "chef_proposed"))],
    };
  },
  "placements.confirm": async (i: { placementId: string }): Promise<Draft> => {
    const { status, chef, shift, client, lines } = await findPlacement(i.placementId);
    if (status !== "accepted") throw new NoCard("Bevestigen kan alleen als de chef de dienst heeft geaccepteerd.");
    return {
      title: "Plaatsing bevestigen",
      lines,
      recipients: [...mailTo(chef.name, chef.email), ...(await clientMail(shift.clientId, client, "shift_confirmed"))],
    };
  },
  "placements.cancel": async (i: { placementId: string }): Promise<Draft> => {
    const placement = await findPlacement(i.placementId);
    const event = takenOffNews(placement.status);
    const recipients = event ? await whoHears(event, placement) : [];
    return {
      title: "Plaatsing annuleren",
      lines: placement.lines,
      recipients,
      warning: `${FINAL} De plek komt weer open.${recipients.length > 0 ? "" : ` ${NOTHING_SENT}`}`,
    };
  },
  "placements.complete": async (i: { placementId: string }): Promise<Draft> => ({
    title: "Plaatsing afronden",
    lines: (await findPlacement(i.placementId)).lines,
    warning: `${FINAL} Er komt een urenregel klaar te staan voor de chef.`,
  }),
  "placements.reply": async (i: { placementId: string; body: string; visibility?: string }): Promise<Draft> => {
    const placement = await findPlacement(i.placementId);
    const { chef, client, lines } = placement;
    const reader =
      i.visibility === "internal" ? "alleen kantoor" : i.visibility === "chef_visible" ? `${chef.name} (chef)` : `${client} (klant)`;
    const recipients =
      i.visibility === "internal"
        ? []
        : await whoHears(i.visibility === "chef_visible" ? "office_message_chef" : "office_message_client", placement);
    return {
      title: "Bericht bij een plaatsing",
      lines: [...lines, ["Wie dit leest", reader]],
      recipients,
      text: i.body,
      warning: recipients.length > 0 ? undefined : NOTHING_SENT,
    };
  },
  "hours.approve": async (i: { hoursId: string }): Promise<Draft> => {
    const { detail, status, lines, amounts, chefMail, clientMail: toClient } = await findHours(i.hoursId);
    if (status !== "client_signed") throw new NoCard(detail.advies);
    return {
      title: "Uren goedkeuren",
      lines: [...lines, ...amounts],
      recipients: [...chefMail, ...(await toClient("hours_approved")), ...(await toClient("rating_pending"))],
      warning: [...detail.flags.map((flag) => `Let op: ${flag}.`), `${FINAL} De uren gaan mee met de volgende uitbetaling.`].join(" "),
    };
  },
  "hours.reject": async (i: { hoursId: string; reason: string }): Promise<Draft> => {
    const { lines, amounts, chefMail, clientMail: toClient } = await findHours(i.hoursId);
    return {
      title: "Uren terugsturen",
      lines: [...lines, ...amounts],
      recipients: [...chefMail, ...(await toClient("hours_admin_rejected"))],
      text: i.reason,
    };
  },
  "hours.send_reminder": async (i: { hoursId: string }): Promise<Draft> => {
    const { detail, status, lines, chefMail, clientMail: toClient } = await findHours(i.hoursId);
    const recipients = ["draft", "client_rejected", "admin_rejected"].includes(status)
      ? chefMail
      : status === "submitted"
        ? await toClient("hours_ready_to_sign")
        : [];
    if (recipients.length === 0) throw new NoCard(`Er is niemand om te herinneren: deze uren staan op "${detail.status}".`);
    return { title: "Herinnering over uren", lines, recipients };
  },
  "clients.decide_shift_request": async (i: {
    requestId: string;
    decision: "approved" | "rejected";
    decisionNotes?: string;
  }): Promise<Draft> => {
    const [request] = await db
      .select()
      .from(clientShiftChangeRequests)
      .where(eq(clientShiftChangeRequests.id, i.requestId))
      .limit(1);
    if (!request) throw new NoCard("Dit verzoek bestaat niet (meer).");
    if (!["pending", "in_progress"].includes(request.status)) throw new NoCard("Over dit verzoek is al beslist.");
    if (request.kind === "change" && i.decision === "approved") throw new NoCard(approveOnPage(request.shiftId, request.id));
    const { client, lines } = await findShift(request.shiftId);
    const cancelsShift = request.kind === "cancel" && i.decision === "approved";
    const placed = await db
      .select({ name: chefs.fullName, email: chefs.email })
      .from(placements)
      .innerJoin(chefs, eq(chefs.id, placements.chefId))
      .where(and(eq(placements.shiftId, request.shiftId), inArray(placements.status, ["proposed", "accepted", "confirmed"])));
    return {
      title: `${request.kind === "cancel" ? "Annulering" : "Wijziging"} van een klant ${i.decision === "approved" ? "goedkeuren" : "afwijzen"}`,
      lines: [...lines, ["Reden van de klant", request.reason], ["Chefs op deze dienst", listed(placed.map((p) => p.name))]],
      recipients: [
        ...(await clientMail(request.clientId, client, "client_shift_change_requested")),
        ...(cancelsShift ? placed.flatMap((chef) => mailTo(chef.name, chef.email)) : []),
      ],
      text: i.decisionNotes,
      warning: cancelsShift ? `${FINAL} De dienst en alle plaatsingen erop worden geannuleerd.` : undefined,
    };
  },
  "chefs.approve_profile_change": (i: { requestId: string; notes?: string }) => profileChange(i.requestId, true, i.notes),
  "chefs.reject_profile_change": (i: { requestId: string; notes?: string }) => profileChange(i.requestId, false, i.notes),
  "chefs.request_profile_data": async (i: { chefId: string; fields: string[]; channel?: string }): Promise<Draft> => {
    const chef = await findChef(i.chefId);
    const byMail = i.channel !== "whatsapp";
    if (byMail && !chef.email) throw new NoCard(`Van ${chef.name} is geen e-mailadres bekend.`);
    return {
      title: `Gegevens opvragen bij ${chef.name}`,
      lines: [["Gevraagd", i.fields.map((field) => FIELD_LABELS[field] ?? field).join(", ")]],
      recipients: byMail ? mailTo(chef.name, chef.email) : [],
      warning: byMail ? undefined : `Er gaat vanzelf niets naar ${chef.name}: het WhatsApp-bericht stuur je zelf.`,
    };
  },
  "chefs.send_availability_reminder": async (i: { chefId?: string }): Promise<Draft> => {
    const targets = i.chefId
      ? [await findChef(i.chefId)]
      : await db
          .select({ name: chefs.fullName, email: chefs.email })
          .from(chefs)
          .where(and(eq(chefs.status, "active"), isNotNull(chefs.email), isNotNull(chefs.userId), isNull(chefs.deletedAt)));
    const recipients = targets.flatMap((chef) => mailTo(chef.name, chef.email));
    if (recipients.length === 0) throw new NoCard("Er is geen chef met een e-mailadres om te herinneren.");
    return {
      title: "Vragen om beschikbaarheid voor volgende week",
      lines: [["Aantal chefs", String(recipients.length)]],
      recipients,
    };
  },
  "onboarding.request_missing": async (i: { chefId?: string }): Promise<Draft> => {
    const one = i.chefId ? await chefOnboardingStatus(i.chefId) : null;
    if (i.chefId && !one) throw new NoCard("Deze chef bestaat niet (meer).");
    if (one?.ready && one.idExpired) throw new NoCard(`Er ontbreekt niets, maar het ID-bewijs van ${one.chef} is verlopen. Vraag om een nieuw.`);
    const targets = one ? (one.ready ? [] : [one]) : await sweepChefOnboarding();
    if (targets.length === 0) throw new NoCard("Er ontbreken geen gegevens.");
    const asked = targets.map((t) => ({ ...t, fields: missingFromChef(t) })).filter((t) => t.fields.length > 0);
    if (asked.length === 0) throw new NoCard("Er is niets te vragen: de kopieën van het ID-bewijs zijn binnen en wachten op controle door kantoor.");

    const canLogIn = await chefsWhoCanLogIn(asked.map((t) => t.chefId));
    const [reached, skipped] = [asked.filter((t) => canLogIn.has(t.chefId)), asked.filter((t) => !canLogIn.has(t.chefId))];
    if (one && skipped.length > 0) throw new NoCard(`${one.chef} kan nog niet inloggen. Nodig deze chef eerst uit.`);
    const notYet = `${skipped.length === 1 ? "Kan" : "Kunnen"} nog niet inloggen en ${skipped.length === 1 ? "krijgt" : "krijgen"} niets: ${listed(skipped.map((t) => t.chef))}.`;
    if (reached.length === 0) throw new NoCard(`${notYet} Nodig hen eerst uit.`);
    const addresses = new Map(
      (
        await db
          .select({ id: chefs.id, email: chefs.email })
          .from(chefs)
          .where(inArray(chefs.id, reached.map((t) => t.chefId)))
      ).map((chef) => [chef.id, chef.email]),
    );
    return {
      title: "Ontbrekende gegevens opvragen",
      lines: reached.map((t) => [t.chef, t.fields.map((field) => FIELD_LABELS[field] ?? field).join(", ")]),
      recipients: reached.flatMap((t) => mailTo(t.chef, addresses.get(t.chefId) ?? null)),
      warning: skipped.length > 0 ? notYet : undefined,
    };
  },
  "intake.convert": async (i: { submissionId: string; kind: "chef" | "client" }, userId: string): Promise<Draft> => {
    const submission = await loadSubmission(i.kind, i.submissionId);
    if (!submission) throw new NoCard(REFUSED.gone);
    const { effectivePerms } = await resolveAiActor(userId);
    const problem = await convertProblem(submission, effectivePerms);
    if (problem) throw new NoCard(refusalText(i.kind, problem));
    return {
      title: i.kind === "chef" ? "Profiel voor een chef maken" : "Profiel voor een klant maken",
      lines: [
        ["Aanmelding van", submissionName(submission)],
        ["E-mailadres", submission.row.email],
        ["Telefoon", submission.row.phone],
      ],
      warning: INVITE_LATER,
    };
  },
  "chefs.create": async (i: Parameters<typeof chefFields>[0], userId: string): Promise<Draft> => {
    const fields = chefFields(i);
    if (typeof fields === "string") throw new NoCard(fields);
    await mayAdd({ kind: "chef", fields }, userId);
    const { hourlyRateMinCents: from, hourlyRateMaxCents: to } = fields;
    return {
      title: `${fields.fullName} toevoegen als chef`,
      lines: [
        ["Naam", fields.fullName],
        ["E-mailadres", fields.email],
        ["Telefoon", fields.phone],
        ["Woonplaats", fields.city],
        ["Vakniveau", fields.vakniveau && formatChefRole(fields.vakniveau)],
        ["Werkt in", fields.segments?.map(formatSegment).join(", ")],
        ["Tarief van", from != null ? perHour(from) : null],
        ["Tarief tot", to != null ? perHour(to) : null],
        ["Kwam binnen via", fields.origin?.how && FOUND_US[fields.origin.how]],
      ],
      warning: `${NOBODY_LIKE_IT} ${INVITE_LATER}`,
    };
  },
  "clients.create": async (i: Parameters<typeof clientFields>[0], userId: string): Promise<Draft> => {
    const fields = clientFields(i);
    if (typeof fields === "string") throw new NoCard(fields);
    await mayAdd({ kind: "client", fields }, userId);
    return {
      title: `${fields.companyName} toevoegen als klant`,
      lines: [
        ["Bedrijf", fields.companyName],
        ["Contactpersoon", fields.contactName],
        ["E-mailadres", fields.email],
        ["Telefoon", fields.phone],
        ["Adres", [fields.address, fields.city].filter(Boolean).join(", ")],
        ["Kwam binnen via", fields.origin?.how && FOUND_US[fields.origin.how]],
      ],
      warning: `${NOBODY_LIKE_IT} ${INVITE_LATER}`,
    };
  },
  "clients.save_contact": async (i: ContactInput, userId: string): Promise<Draft> => {
    const client = await findClient(i.clientId);
    const { form, now } = await contactForm(i);
    const { contact, problem } = typedContact(form);
    if (problem) throw new NoCard(problem);
    if (now && Object.keys(changedFields(contact, now)).length === 0) throw new NoCard("Er verandert niets aan deze contactpersoon.");
    const routes = routesOf(await mailRoutes(i.clientId), i.role);
    // Two hotels of one group can share an address. A mistake looks the same, so the card names them.
    const { effectivePerms } = await resolveAiActor(userId);
    const elsewhere = (await findSame("client", { email: contact.email }, effectivePerms)).filter((m) => m.record && m.id !== i.clientId);
    const off = routes.filter((route) => route.because === "switched_off").length;
    const money = routes.some((route) => ["invoice_sent", "hours_ready_to_sign", "hours_approved"].includes(route.event));
    return {
      title: `Contactpersoon van ${client.name} ${now ? "wijzigen" : "toevoegen"}`,
      lines: [
        ["Klant", client.name],
        ["Waarvoor", CONTACT_ROLES[i.role].label],
        ["Nu", contactLine(now)],
        ["Wordt", contactLine(contact)],
        ["Dit adres staat ook bij", elsewhere.map((match) => matchText("client", match)).join("; ")],
        ...routes.map((route): [string, string] => [route.what, `gaat nu naar ${route.to.join(" en ") || "niemand"} (${route.why})`]),
        [
          "Mail daarna",
          routes.length === 0
            ? "Deze persoon krijgt vanzelf geen mail."
            : !contact.receivesNotifications
              ? "De mail staat uit voor deze persoon."
              : off === routes.length
                ? "De klant heeft deze mail zelf uitgezet, dus deze persoon krijgt niets."
                : `Deze persoon krijgt de mail op ${contact.email}${off > 0 ? ", behalve wat de klant zelf heeft uitgezet" : ""}.`,
        ],
      ],
      warning: money
        ? `${NOTHING_SENT} In facturen en in de mail over uren staan bedragen: kijk of het adres klopt.`
        : NOTHING_SENT,
    };
  },
  "inboxes.grant_access": async (i: { inboxId: string; userEmail: string }): Promise<Draft> => ({
    title: "Toegang tot een mailbox geven",
    lines: await inboxAccess(i.inboxId, i.userEmail),
  }),
  "inboxes.revoke_access": async (i: { inboxId: string; userEmail: string }): Promise<Draft> => ({
    title: "Toegang tot een mailbox intrekken",
    lines: await inboxAccess(i.inboxId, i.userEmail),
  }),
  "shifts.create": async (i: ShiftInput & { clientId: string; startsAt: string; endsAt: string }): Promise<Draft> => {
    const usual = await clientDefaults(i.clientId);
    if (!usual || usual.removed) throw new NoCard("Deze klant bestaat niet (meer).");
    const place = placeOfShift(i, usual);
    // The way `createShift` fills in what was left out.
    const made: Record<string, unknown> = {
      ...i,
      ...place,
      dressCode: i.dressCode?.trim() || usual.dressCode,
      clientReference: flat(i.clientReference),
    };
    const { name: onsiteContactName, phone: onsiteContactPhone } = ownContact(
      { name: i.onsiteContactName, phone: i.onsiteContactPhone },
      usual.contact,
    );
    return {
      title: `Nieuwe dienst bij ${usual.companyName}`,
      lines: [
        ["Klant", usual.companyName],
        ["Wanneer", validTimes(typedTime(i.startsAt), typedTime(i.endsAt))],
        ...SHIFT_FIELDS.filter(([field]) => made[field] != null).map(
          ([field, label, show]): [string, string] => [label, show(made[field])],
        ),
        ["Melden bij", contactInWords(contactOnShift({ onsiteContactName, onsiteContactPhone }, usual.contact))],
      ],
      warning: [whyNoAddress(place, usual), NOTHING_SENT].filter(Boolean).join(" "),
    };
  },
  "shifts.update": async (i: Parameters<typeof readShiftChange>[0]): Promise<Draft> => {
    for (const time of [i.startsAt, i.endsAt]) if (time) typedTime(time);
    const { plan } = await readShiftChange(i);
    if (!plan.ok) throw new NoCard(plan.error);
    if (plan.changed.length === 0 && !plan.contactChanged) throw new NoCard("Er verandert niets aan deze dienst.");
    const { before, after, asked, saidYes } = plan;
    const { client, clientUserId, lines } = await findShift(i.shiftId);
    const changed = (field: string) => plan.changed.some((c) => c.field === field);
    const fields = SHIFT_FIELDS.filter(([field]) => changed(field)).map(([field, label, show]): [string, string] => [
      label,
      `${before[field] == null ? "niet ingevuld" : show(before[field])} wordt ${after[field] == null ? "leeg" : show(after[field])}`,
    ]);
    const oldStreet = changed("city") && !changed("location") && after.location;
    const oldTown = changed("location") && !changed("city") && !namesTown(after.location, after.city) && after.city;
    const usual = (await clientDefaults(before.clientId))!;
    const contact = plan.contactChanged && contactOnShift(after, usual.contact);

    const hears = [
      ...asked.map((p) => ({ name: p.name, by: chefHears("shift_changed", p.status, p, after) })),
      ...saidYes.map((p) => ({ name: p.name, by: chefHears("chef_asked_again", p.status, p, after) })),
      ...(plan.clientHears
        ? [{ name: client, by: await clientHears("shift_changed_client", client, clientUserId, after) }]
        : []),
    ];
    const silent = hears.filter((who) => who.by.length === 0);
    const warning = [
      saidYes.length > 0 &&
        `${namesOf(saidYes)} ${saidYes.length === 1 ? "zei" : "zeiden"} ja op de dienst van nu, en ${saidYes.length === 1 ? "staat" : "staan"} niet meer vast tot er een nieuw ja is.`,
      silent.length > 0 && `Geen bericht naar ${namesOf(silent)}: bel zelf.`,
      hears.length === 0 && NOTHING_SENT,
      oldStreet && `Het adres blijft ${oldStreet}. Kijk of dat klopt voor ${after.city ?? "deze dienst"}.`,
      changed("city") && whyNoAddress(placeOfShift(after, usual), usual),
      oldTown && `De plaats blijft ${oldTown}. Kijk of dat klopt bij het nieuwe adres.`,
      changed("clientRateCents") &&
        plan.booked &&
        "Er is al een chef bevestigd voor het oude tarief van de klant. Stem het nieuwe eerst met de klant af.",
    ].filter(Boolean);
    return {
      title: "Dienst wijzigen",
      lines: [
        ...lines,
        ["Tijd wordt", changed("startsAt") || changed("endsAt") ? when(after.startsAt, after.endsAt) : null],
        ...fields,
        ["Melden bij wordt", contact ? contactInWords(contact) : null],
        ["Vragen we opnieuw", namesOf(saidYes)],
        ["Krijgt een nieuw voorstel", namesOf(asked)],
      ],
      recipients: hears.flatMap((who) => who.by),
      warning: warning.length > 0 ? warning.join(" ") : undefined,
      // Only who stands on this card is asked again.
      names: { askAgain: namesOf(saidYes) },
    };
  },
  "roster.publish": async (i: { period?: "this_week" | "next_week" | "this_month" }): Promise<Draft> => {
    const period = rosterPeriod(i.period);
    const drafts = await db
      .select({ chef: chefs.fullName, chefEmail: chefs.email, client: clients.companyName, clientId: clients.id })
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .innerJoin(chefs, eq(chefs.id, placements.chefId))
      .innerJoin(clients, eq(clients.id, shifts.clientId))
      .where(
        and(eq(placements.status, "draft"), gte(shifts.startsAt, period.startUtc), lt(shifts.startsAt, period.endUtc)),
      );
    if (drafts.length === 0) throw new NoCard(`Er staan ${period.label} geen concepten klaar.`);
    const clientNames = new Map(drafts.map((d) => [d.clientId, d.client]));
    const clientMails = await Promise.all([...clientNames].map(([id, name]) => clientMail(id, name, "chef_proposed")));
    return {
      title: `Concepten van ${period.label} publiceren`,
      lines: [
        ["Periode", period.dates],
        ["Aantal", String(drafts.length)],
        ["Chefs", listed(drafts.map((d) => d.chef))],
        ["Klanten", listed(drafts.map((d) => d.client))],
      ],
      recipients: [...drafts.flatMap((d) => mailTo(d.chef, d.chefEmail)), ...clientMails.flat()],
      warning:
        "Elke chef krijgt een uitnodiging en elke klant ziet wie er is voorgesteld. Een concept dat niet meer kan, wordt overgeslagen.",
    };
  },
  "roster.autofill": (i: { period?: "this_week" | "next_week" | "this_month" }) => {
    const period = rosterPeriod(i.period);
    return rosterConcept(period, `Open plekken van ${period.label} vullen`);
  },
  "roster.copy_last_week": (i: { period?: "this_week" | "next_week" }) => {
    const period = rosterPeriod(i.period);
    return rosterConcept(period, `Chefs van een week eerder overnemen in ${period.label}`);
  },
  // From here on: internal ones, which only wait for a yes after text by others was read.
  "memory.remember": (i: { text: string }): Draft => ({ title: "Onthouden", text: i.text, warning: AFTER_READING }),
  "memory.forget": async (i: { id: string }, userId: string): Promise<Draft> => {
    const fact = (await listOwnerMemory(userId)).find(({ id }) => id === i.id);
    if (!fact) throw new NoCard("Dat stond niet (meer) bij wat ik voor je onthoud.");
    return { title: "Niet meer onthouden", text: fact.text, warning: AFTER_READING };
  },
  "reminders.create": (i: { body: string; dueAt?: string }): Draft => ({
    title: "Op je takenlijst zetten",
    lines: [["Wanneer", i.dueAt && showTime(i.dueAt)]],
    text: i.body,
    warning: AFTER_READING,
  }),
  "reminders.complete": async (i: { id: string }, userId: string): Promise<Draft> => {
    const task = (await listOwnerReminders(userId)).find(({ id }) => id === i.id);
    if (!task) throw new NoCard("Die taak staat niet (meer) op je lijst.");
    return { title: "Afvinken op je takenlijst", text: task.body, warning: AFTER_READING };
  },
  "agenda.remember": async (i: {
    title: string;
    date?: string;
    time?: string;
    notes?: string;
    linkedChefId?: string;
    linkedClientId?: string;
  }): Promise<Draft> => ({
    title: "Op de agenda zetten",
    lines: [
      ["Wat", i.title],
      ["Wanneer", showTime(`${i.date?.trim() || amsterdamDayKey(new Date())}T${i.time?.trim() || "09:00"}`)],
      ["Chef", i.linkedChefId && (await findChef(i.linkedChefId)).name],
      ["Klant", i.linkedClientId && (await findClient(i.linkedClientId)).name],
    ],
    text: i.notes,
    warning: AFTER_READING,
  }),
  "chefs.update_contact": async (i: { chefId: string; phone?: string; fullName?: string; city?: string }): Promise<Draft> => ({
    title: `Gegevens van ${(await findChef(i.chefId)).name} wijzigen`,
    lines: [
      ["Telefoon wordt", i.phone],
      ["Naam wordt", i.fullName],
      ["Woonplaats wordt", i.city],
    ],
    warning: AFTER_READING,
  }),
  "chefs.set_availability": async (i: { chefId: string; from: string; to: string; state: "blocked" | "free" }): Promise<Draft> => {
    const chef = await findChef(i.chefId);
    const problem = daysProblem(i.from, i.to);
    if (problem) throw new NoCard(problem);
    const { from, to } = daysFromToday(i.from, i.to);
    const booked = i.state === "blocked" ? await bookedShifts([i.chefId], from, to) : [];
    return {
      title: `${chef.name} op ${i.state === "blocked" ? "niet beschikbaar" : "weer beschikbaar"} zetten`,
      lines: [
        ["Chef", chef.name],
        ["Dagen", periodInWords(from, to)],
        ["Nu goedgekeurd vrij", i.state === "free" ? await timeOffIn(i.chefId, from, to) : ""],
        ["Blijft ingepland", booked.map((shift) => `${shift.client}, ${when(shift.startsAt, shift.endsAt)}`).join("; ")],
      ],
      warning: `${AFTER_READING} ${NOTHING_SENT}`,
    };
  },
  "chefs.enrich_from_cv": async (i: { chefId: string }): Promise<Draft> => ({
    title: `Voorstellen maken uit het cv van ${(await findChef(i.chefId)).name}`,
    lines: [["Daarna", "Kantoor kijkt ze na op de chefpagina. Er verandert niets vanzelf."]],
    warning: AFTER_READING,
  }),
} as unknown as Record<string, (input: never, userId: string) => Draft | Promise<Draft>>;

export type PreparedAction =
  | { ok: true; tool: string; input: unknown; card: ActionCard }
  | { ok: false; error: string };

/** The same for two cards that say the same. The order in which the database gave its rows does not count. */
export function fingerprintOf(card: ActionCard): string {
  return hashInput({ ...card, recipients: [...card.recipients].sort(), lines: card.lines.map((l) => `${l.label}: ${l.value}`).sort() });
}

/** The card for one action, and the input as it will be carried out after approval. */
export async function prepareAction(tool: AnyTool, rawInput: unknown, userId: string): Promise<PreparedAction> {
  const build = CARDS[tool.name];
  if (!build) return { ok: false, error: `"${tool.title}" kan niet via de assistent. Doe dit zelf op de pagina.` };
  try {
    const input = tool.input.parse(rawInput);
    const { names, lines = [], recipients = [], ...card } = await build(input as never, userId);
    return {
      ok: true,
      tool: tool.name,
      input: { ...input, ...names },
      card: {
        title: card.title,
        ...(card.text ? { text: card.text } : {}),
        ...(card.warning ? { warning: card.warning } : {}),
        risk: tool.risk === "financial" ? "financial" : "outbound",
        lines: lines.flatMap(([label, value]) => (value ? [{ label, value }] : [])),
        recipients: [...new Set(recipients)],
      },
    };
  } catch (err) {
    if (err instanceof NoCard) return { ok: false, error: err.message };
    console.error(`[ai] no card for ${tool.name}:`, err instanceof Error ? err.message : err);
    return { ok: false, error: `De gegevens voor "${tool.title}" zijn niet gevonden. Zoek ze eerst op.` };
  }
}
