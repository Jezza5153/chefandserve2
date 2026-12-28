/** The cards about shifts, who works on them, and the roster. */
import { and, count, eq, gte, lt } from "drizzle-orm";

import {
  AFTER_READING,
  chefHears,
  clientHears,
  clientMail,
  type Draft,
  FINAL,
  findChef,
  findPlacement,
  findShift,
  listed,
  mailTo,
  NoCard,
  NOTHING_SENT,
  noUndo,
  perHour,
  UNDO,
  when,
  whoHears,
} from "@/lib/ai/runtime/cards/find";
import {
  acceptedIn,
  BY_WEEK,
  conceptAt,
  type ConceptInput,
  conceptsIn,
  NO_CONCEPT,
  noYes,
  SHIFT_OVER,
  type TakeOffInput,
} from "@/lib/ai/tools/acting/planning";
import { mustReadTime } from "@/lib/ai/tools/fields";
import { namesOf, readShiftChange } from "@/lib/ai/tools/shift-update";
import { db } from "@/lib/db/client";
import { chefs, clients, placements, shifts } from "@/lib/db/schema";
import { countsAgainstChef, DROP_OUT_REASONS } from "@/lib/domain/chef-drops-out";
import { checkPlacement, type Finding, officeVerdict } from "@/lib/domain/placement-guard";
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
import { takenOffNews } from "@/lib/domain/shift-news";
import { addDaysToKey, amsterdamDayKey, formatDutchDay, getAmsterdamWeekRange } from "@/lib/dutch-time";
import { formatShiftRole } from "@/lib/labels";
import { shiftInWords } from "@/lib/publish-skip-label";
import { getAmsterdamMonthGrid } from "@/lib/roster-format";

const yesNo = (v: unknown) => (v ? "ja" : "nee");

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

async function rosterConcept(period: ReturnType<typeof rosterPeriod>, title: string, undo = noUndo("haal de concepten weg op het planbord")): Promise<Draft> {
  const [open] = await db
    .select({ n: count() })
    .from(shifts)
    .where(and(gte(shifts.startsAt, period.startUtc), lt(shifts.startsAt, period.endUtc), eq(shifts.status, "open")));
  if (!open?.n) throw new NoCard(`Er zijn ${period.label} geen open diensten.`);
  return {
    title,
    undo,
    lines: [
      ["Periode", period.dates],
      ["Open diensten", String(open.n)],
    ],
    warning: `${NOTHING_SENT} Het worden concepten: bekijk ze op het planbord en publiceer ze daarna.`,
  };
}

export const planningCards = {
  "placements.propose": async (i: { shiftId: string; chefId: string }): Promise<Draft> => {
    const chef = await findChef(i.chefId);
    const { shift, client, lines } = await findShift(i.shiftId);
    return {
      title: `${chef.name} voorstellen`,
      undo: noUndo("haal de chef van de dienst"),
      lines: [["Chef", chef.name], ...lines],
      recipients: [...mailTo(chef.name, chef.email), ...(await clientMail(shift.clientId, client, "chef_proposed"))],
    };
  },
  "placements.confirm": async (i: { placementId: string }): Promise<Draft> => {
    const { status, chef, shift, client, lines } = await findPlacement(i.placementId);
    if (status !== "accepted") throw new NoCard("Bevestigen kan alleen als de chef de dienst heeft geaccepteerd.");
    return {
      title: "Plaatsing bevestigen",
      undo: noUndo("haal de chef van de dienst"),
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
      undo: noUndo("stel de chef opnieuw voor"),
      lines: placement.lines,
      recipients,
      warning: `${FINAL} De plek komt weer open.${recipients.length > 0 ? "" : ` ${NOTHING_SENT}`}`,
    };
  },
  "placements.confirm_accepted": async (i: { placementIds?: string[]; period?: Parameters<typeof acceptedIn>[0] }): Promise<Draft> => {
    const ids = i.placementIds?.length ? [...new Set(i.placementIds)] : await acceptedIn(i.period ?? "this_week");
    if (ids.length === 0) throw new NoCard("Er is niemand om te bevestigen: geen chef heeft in deze periode ja gezegd.");
    const items = await Promise.all(
      ids.map(async (id) => {
        const { status, chef, shift, client } = await findPlacement(id);
        const label = `${chef.name} op ${shiftInWords({ client, startsAt: shift.startsAt })}`;
        if (status !== "accepted") return { label, leftOut: noYes(status) };
        const { blockers } = officeVerdict((await checkPlacement(db, shift.id, [chef.id])).get(chef.id) ?? [], null);
        if (blockers.length > 0) return { label, leftOut: blockers.join(", ") };
        return { label, recipients: [...mailTo(chef.name, chef.email), ...(await clientMail(shift.clientId, client, "shift_confirmed"))] };
      }),
    );
    return { title: "Chefs bevestigen", undo: noUndo("haal de chef van de dienst"), list: { field: "placementIds", values: ids, items } };
  },
  "placements.answer": async (i: { placementId: string; answer: "yes" | "no" }): Promise<Draft> => {
    const placement = await findPlacement(i.placementId);
    if (placement.status !== "proposed") throw new NoCard("Deze chef wacht niet op een antwoord.");
    const recipients = i.answer === "no" ? await whoHears("offer_withdrawn", placement) : [];
    return {
      title: i.answer === "yes" ? "Vastleggen: de chef komt" : "Vastleggen: de chef komt niet",
      undo: noUndo(i.answer === "yes" ? "haal de chef van de dienst" : "stel de chef opnieuw voor"),
      lines: placement.lines,
      recipients,
      ...(recipients.length === 0 && { warning: NOTHING_SENT }),
    };
  },
  "placements.take_off": async (i: TakeOffInput): Promise<Draft> => {
    const placement = await findPlacement(i.placementId);
    const { status, chef, shift, client, clientUserId, lines } = placement;
    if (status === "draft") throw new NoCard("Dit is nog een concept. Haal het van het planbord met roster.concept.");
    const event = takenOffNews(status, i.reason === "no_show");
    if (!event || status === "completed") throw new NoCard("Deze chef staat niet (meer) op de dienst.");
    const saidYes = status !== "proposed";
    const toChef = chefHears(event, status, chef, shift);
    const toClient = await clientHears(event, client, clientUserId, shift);
    // Once the shift is over nobody has to be called about it.
    const call = shift.endsAt <= new Date() ? [] : [
      ...(toChef.length === 0 && i.reason !== "no_show" ? [chef.name] : []),
      ...(toClient.length === 0 && saidYes ? [client] : []),
    ];
    const instead = [...new Set(i.proposeInstead ?? [])];
    const found = instead.length > 0 ? await checkPlacement(db, shift.id, instead) : new Map<string, Finding[]>();
    const next = await Promise.all(
      instead.map(async (id) => {
        const person = await findChef(id);
        // The place of the chef who goes is still taken now.
        const { blockers } = officeVerdict((found.get(id) ?? []).filter((f) => f.kind !== "full"), null);
        if (id === chef.id) throw new NoCard(`${chef.name} kan niet voor zichzelf invallen.`);
        if (blockers.length > 0) throw new NoCard(`${person.name} kan niet invallen: ${blockers.join(", ")}. Kies een ander.`);
        return person;
      }),
    );
    return {
      title: "Chef van de dienst halen",
      undo: noUndo("stel de chef opnieuw voor"),
      lines: [
        ...lines,
        ["Reden", saidYes ? `${DROP_OUT_REASONS[i.reason]}. ${countsAgainstChef(i.reason) ? "Dit telt mee voor hoe betrouwbaar deze chef is." : "Dit telt niet mee voor de chef."}` : null],
        ["Daarna voorstellen", next.map(({ name }) => name).join(", ")],
      ],
      recipients: [
        ...toChef,
        ...toClient,
        ...next.flatMap(({ name, email }) => mailTo(name, email)),
        ...(next.length > 0 ? await clientMail(shift.clientId, client, "chef_proposed") : []),
      ],
      ...(i.note?.trim() && { text: i.note }),
      warning: `${FINAL} De plek komt weer open.${call.length > 0 ? ` Geen bericht voor ${call.join(" en ")}: bel zelf.` : ""}`,
    };
  },
  "placements.complete": async (i: { placementId: string }): Promise<Draft> => ({
    title: "Plaatsing afronden",
    undo: noUndo("corrigeer de uren"),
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
      undo: noUndo(),
      lines: [...lines, ["Wie dit leest", reader]],
      recipients,
      text: i.body,
      warning: recipients.length > 0 ? undefined : NOTHING_SENT,
    };
  },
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
      undo: noUndo("zeg de dienst af"),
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
      undo: noUndo("wijzig de dienst opnieuw"),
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
      undo: noUndo("haal de chef van de dienst"),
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
  "roster.concept": async (i: ConceptInput): Promise<Draft> => {
    if (i.action === "put" || i.action === "remove") {
      const { chef, place, over, conceptId } = await conceptAt(i).catch((err: Error) => {
        throw new NoCard(err.message);
      });
      if (i.action === "remove" && !conceptId) throw new NoCard(NO_CONCEPT);
      if (i.action === "put" && over) throw new NoCard(SHIFT_OVER);
      const title = i.action === "put" ? "Chef als concept neerzetten" : "Concept weghalen";
      return { title, undo: UNDO, lines: [["Chef", chef], ["Dienst", place]], warning: `${NOTHING_SENT} ${AFTER_READING}` };
    }
    if (i.action === "copy_last_week" && i.period === "this_month") throw new NoCard(BY_WEEK);
    const period = rosterPeriod(i.period);
    if (i.action === "fill") return rosterConcept(period, `Open plekken van ${period.label} vullen`, UNDO);
    if (i.action === "copy_last_week") return rosterConcept(period, `Chefs van een week eerder overnemen in ${period.label}`, UNDO);
    const concepts = await conceptsIn(period);
    if (concepts.length === 0) throw new NoCard(`Er staan ${period.label} geen concepten.`);
    return {
      title: `Concepten van ${period.label} weghalen`,
      undo: UNDO,
      lines: [
        ["Periode", period.dates],
        ["Aantal", String(concepts.length)],
        ["Chefs", listed(concepts.map((c) => c.chef))],
        ["Klanten", listed(concepts.map((c) => c.client))],
      ],
      warning: `${NOTHING_SENT} Wat al is voorgesteld of bevestigd blijft staan.`,
    };
  },
};
