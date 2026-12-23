/** The cards about clients, and what they ask for. */
import { and, eq, gte, inArray, notInArray } from "drizzle-orm";

import { resolveAiActor } from "@/lib/ai/runtime/actor";
import {
  AFTER_READING,
  asTheTool,
  clientMail,
  type Draft,
  FINAL,
  findClient,
  findShift,
  INVITE_LATER,
  type Lines,
  listed,
  mailTo,
  mayAdd,
  NOBODY_LIKE_IT,
  NoCard,
  NOTHING_SENT,
  noUndo,
  UNDO,
} from "@/lib/ai/runtime/cards/find";
import { type ClientUpdate, clientValueInWords, readClientUpdate } from "@/lib/ai/tools/acting/client-update";
import { type Invite, readInvite } from "@/lib/ai/tools/acting/portal-invite";
import { clientFields } from "@/lib/ai/tools/add-people";
import { contactForm, type ContactInput } from "@/lib/ai/tools/client-contacts";
import { db } from "@/lib/db/client";
import { chefs, clientShiftChangeRequests, placements, shifts, users } from "@/lib/db/schema";
import { CONTACT_ROLES, mailRoutes, routesOf, typedContact } from "@/lib/domain/client-contacts";
import { CLIENT_BRIEFING, CLIENT_FIELDS, type ClientField, clientValue, isClientField } from "@/lib/domain/client-edit";
import { findSame, matchText } from "@/lib/domain/new-people";
import { FOUND_US } from "@/lib/domain/origin-label";
import { changedFields } from "@/lib/typed-fields";

/** A change a client asked for is approved by saving it, on the page that shows the request next to the shift. */
const approveOnPage = (shiftId: string, requestId: string) =>
  `Een wijziging keur je niet hier goed, maar op de pagina 'Dienst wijzigen': /admin/business/shifts/${shiftId}/bewerken?verzoek=${requestId}. Pas de dienst daar aan. Met opslaan is het verzoek akkoord, en de klant leest wat er is gewijzigd.`;

/** A contact on one line, or that there is nobody. */
const contactLine = (contact?: { name: string; title: string | null; email: string; phone: string | null }) =>
  contact ? [contact.name, contact.title, contact.email, contact.phone].filter(Boolean).join(" · ") : "niemand";

export const clientsCards = {
  "clients.create": async (i: Parameters<typeof clientFields>[0], userId: string): Promise<Draft> => {
    const fields = clientFields(i);
    if (typeof fields === "string") throw new NoCard(fields);
    await mayAdd({ kind: "client", fields }, userId);
    return {
      title: `${fields.companyName} toevoegen als klant`,
      undo: noUndo("pas het profiel aan"),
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
  "clients.update": async (i: ClientUpdate): Promise<Draft> => {
    const { client, set } = await asTheTool(() => readClientUpdate(i));
    const standing = Object.fromEntries(Object.keys(set).filter(isClientField).map((field) => [field, clientValue(client, field)]));
    const becomes = changedFields(set, standing);
    const fields = Object.keys(becomes).filter(isClientField);
    if (fields.length === 0) throw new NoCard("Dit staat al zo.");
    const has = (...some: ClientField[]) => some.some((field) => fields.includes(field));
    const [login] = has("email") && client.userId ? await db.select({ email: users.email }).from(users).where(eq(users.id, client.userId)) : [];
    const invoices = has("billingEmail") ? (await mailRoutes(client.id)).find((route) => route.event === "invoice_sent") : undefined;
    const today = new Date();
    const booked =
      has("status") && ["paused", "archived"].includes(becomes.status ?? "")
        ? await db.$count(shifts, and(eq(shifts.clientId, client.id), gte(shifts.startsAt, today), notInArray(shifts.status, ["cancelled", "completed"])))
        : 0;
    const warnings = [
      has(...CLIENT_BRIEFING) && "Dit lezen de chefs die hier komen werken. Er mag dus niets in over geld of over andere mensen.",
      has("companyName", "kvk", "btw", "paymentTermsDays") && "Dit geldt voor nieuwe facturen. Een factuur die al verstuurd is verandert niet mee.",
      invoices?.because === "contact" && `Facturen gaan nu naar ${invoices.to.join(" en ")}, want er is een contactpersoon voor facturen. Dat blijft zo.`,
      has("email") && "Mail voor deze klant gaat voortaan naar dit adres, behalve waar een contactpersoon voor is.",
      login && `Inloggen blijft met ${login.email}.`,
      booked > 0 && `Er ${booked === 1 ? "staat nog 1 dienst" : `staan nog ${booked} diensten`} gepland. Die ${booked === 1 ? "blijft" : "blijven"} staan.`,
      NOTHING_SENT,
    ].filter(Boolean);
    return {
      title: `Gegevens van ${client.companyName} wijzigen`,
      undo: UNDO,
      lines: fields.map((field): Lines[number] => [CLIENT_FIELDS[field].label, `${clientValueInWords(field, standing[field])} wordt ${clientValueInWords(field, becomes[field])}`]),
      warning: warnings.length > 1 ? warnings.join(" ") : `${AFTER_READING} ${NOTHING_SENT}`,
    };
  },
  "portal.invite": async (i: Invite, userId: string): Promise<Draft> => {
    const { effectivePerms } = await resolveAiActor(userId);
    const { name, email, waiting } = await asTheTool(() => readInvite(i, effectivePerms));
    return {
      title: `${name} uitnodigen voor het portaal`,
      undo: noUndo("blokkeer het account op het profiel"),
      lines: [
        ["Logt in met", email],
        ["Krijgt", "een mail met de knop 'Open portaal'"],
        ["Uitnodiging", waiting ? "stond al klaar, en wordt nu actief" : null],
      ],
      recipients: mailTo(name, email),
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
      undo: noUndo("wijzig de contactpersoon opnieuw"),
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
      undo: noUndo(cancelsShift ? "maak een nieuwe dienst" : undefined),
      lines: [...lines, ["Reden van de klant", request.reason], ["Chefs op deze dienst", listed(placed.map((p) => p.name))]],
      recipients: [
        ...(await clientMail(request.clientId, client, "client_shift_change_requested")),
        ...(cancelsShift ? placed.flatMap((chef) => mailTo(chef.name, chef.email)) : []),
      ],
      text: i.decisionNotes,
      warning: cancelsShift ? `${FINAL} De dienst en alle plaatsingen erop worden geannuleerd.` : undefined,
    };
  },
};
