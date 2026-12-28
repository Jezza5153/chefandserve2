/**
 * A client asks for people in the portal: from the form to a request in the inbox of the office.
 *
 * The form carries a random id. The same form sent again (a double tap, a lost connection) finds its
 * own request: nothing is stored twice and the office hears it once. A form that was changed in
 * between is a new request. Somebody who goes back or has a second tab gets a new form: the same
 * request once more within the hour is then refused, and the client reads where the first one is.
 *
 * The office hears it by mail and in the app, see `requestDetailRows` for what it reads. A client whose
 * data was erased is the exception, see `erased-resubmission.ts`. Which fields are asked depends on
 * `askedFields()`.
 */
import { createHash, randomUUID } from "node:crypto";

import { and, desc, eq, gt, inArray, like, notInArray, notLike, sql } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { clients, clientSubmissions } from "@/lib/db/schema";
import { withTx, type TxConn } from "@/lib/db/tx";
import { shiftAddress } from "@/lib/domain/chef-today";
import { keptApart, tellPrivacyAboutReturn } from "@/lib/domain/erased-resubmission";
import { MAX_ORDER_NUMBER } from "@/lib/domain/invoice-lines";
import { mailOfficeAboutLead } from "@/lib/domain/lead-mail";
import { readRequestDetails, requestDetailRows, requestTimes, type RequestDetails } from "@/lib/domain/portal-request-details";
import { requestRoleLabel } from "@/lib/domain/request-role";
import { addDaysToKey, amsterdamDayKey, formatDutchDay, parseDutchDateTime, skippedTimeMessage } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { recipientsFor, tellOffice } from "@/lib/notifications";
import { expandOccurrences } from "@/lib/recurrence";
import { typedFields } from "@/lib/typed-fields";

export const REQUEST_ROLES = [
  { value: "keukenhulp", label: "Keukenhulp" },
  { value: "commis", label: "Commis chef" },
  { value: "chef_de_partie", label: "Chef de partie" },
  { value: "sous_chef", label: "Sous-chef" },
  { value: "chef_de_cuisine", label: "Chef de cuisine" },
  { value: "executive_chef", label: "Executive chef" },
  { value: "patissier", label: "Patissier" },
  { value: "banqueting", label: "Banqueting" },
  { value: "breakfast", label: "Breakfast" },
  { value: "roomservice", label: "Roomservice" },
  { value: "bediening", label: "Bediening" },
  { value: "host", label: "Host(ess)" },
  { value: "runner", label: "Runner" },
  { value: "other", label: "Anders (specificeer in opmerking)" },
];

/** More than this is a story: that has a field of its own. */
const MAX_LINE = 200;
const MAX_NOTES = 4000;
const MAX_BREAK = 240;
/** So long the same request in another form counts as sent twice. */
const SENT_TWICE_MS = 60 * 60_000;
/** Nobody works on these any more: asking the same again is a new request. */
const CLOSED: (typeof clientSubmissions.$inferSelect)["status"][] = ["cancelled_by_client", "rejected"];

/** The fields that are only there once their switch is on. */
export const askedFields = () => ({
  times: env.CLIENT_PORTAL_NEW_ENABLED === "true",
  orderNumber: env.CLIENT_INVOICE_DETAILS_ENABLED === "true",
});

/** Who asks. Always looked up from the login, never from the form. */
export async function requestingClient(userId: string) {
  const [client] = await db
    .select({
      id: clients.id,
      companyName: clients.companyName,
      contactName: clients.contactName,
      email: clients.email,
      phone: clients.phone,
      address: clients.address,
      shiftAddress: clients.shiftAddress,
      city: clients.city,
      segment: clients.segment,
    })
    .from(clients)
    .where(eq(clients.userId, userId))
    .limit(1);
  return client ?? null;
}
export type RequestingClient = NonNullable<Awaited<ReturnType<typeof requestingClient>>>;

/** What stands in the form when it opens. */
export type RequestStart = {
  role: string;
  headcount: number;
  startTime: string;
  endTime: string;
  breakMinutes: string;
  address: string;
};

const usualAddress = (client: RequestingClient) => shiftAddress({ location: null, city: null }, client) ?? "";

export const emptyRequest = (client: RequestingClient): RequestStart => ({
  role: "",
  headcount: 1,
  startTime: "",
  endTime: "",
  breakMinutes: "",
  address: usualAddress(client),
});

/** "Zelfde als vorige keer": the last request of this client, without its day. Null when there is none. */
export async function lastRequest(client: RequestingClient): Promise<RequestStart | null> {
  const [last] = await db
    .select()
    .from(clientSubmissions)
    .where(and(eq(clientSubmissions.clientId, client.id), eq(clientSubmissions.source, "client_portal")))
    .orderBy(desc(clientSubmissions.createdAt))
    .limit(1);
  if (!last) return null;
  const details = readRequestDetails(last.rawPayload);
  return {
    role: REQUEST_ROLES.find((r) => r.value === last.roleRequested)?.value ?? "",
    headcount: last.headcount ?? 1,
    startTime: details.startTime ?? "",
    endTime: details.endTime ?? "",
    breakMinutes: String(details.breakMinutes ?? ""),
    // Before the address was asked, a request held the town only.
    address: details.startTime === undefined ? usualAddress(client) : (last.location ?? ""),
  };
}

const inWords = (day: string) => formatDutchDay(day, { weekday: "long", day: "numeric", month: "long", year: "numeric" });

/** The form, read field by field. Nothing is guessed: what cannot be read is a sentence with the name of the field. */
function readRequest(form: FormData) {
  const typed = typedFields(form);
  const asks = askedFields();
  const line = (field: string, label: string, max = MAX_LINE) => {
    const text = typed.text(field).replace(/\s+/g, " ");
    if (text.length > max) typed.refuse(label, `dit is te lang. Het mag hooguit ${max} tekens zijn.`);
    return text;
  };
  const day = (field: string, label: string, required: boolean) => {
    const text = typed.text(field);
    if (!text && !required) return "";
    // Noon exists on every day.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !parseDutchDateTime(text, "12:00")) typed.refuse(label, "kies een datum.");
    return text;
  };

  const role = typed.choice("roleNeeded", "Welke rol", REQUEST_ROLES.map((r) => r.value), true) ?? "";
  const segment = line("segment", "Segment");
  const startDate = day("startDate", "Startdatum", true);
  const endDate = day("endDate", "Einddatum", false);
  if (startDate && startDate < amsterdamDayKey(new Date())) typed.refuse("Startdatum", "deze dag is al voorbij.");
  if (endDate && endDate < startDate) typed.refuse("Einddatum", "deze dag ligt vóór de startdatum.");
  const headcount = typed.whole("headcount", "Aantal personen", 1, 99) ?? 1;

  const repeats = typed.text("repeat") === "on";
  const freq = typed.text("repeatFreq") === "biweekly" ? ("biweekly" as const) : ("weekly" as const);
  const until = repeats ? day("repeatUntil", "Herhaal tot", true) : "";
  if (until && until < startDate) typed.refuse("Herhaal tot", "deze dag ligt vóór de startdatum.");

  const details: RequestDetails = {};
  let address = "";
  if (asks.times) {
    const time = (field: string, label: string) => {
      if (typed.text(`${field}Unknown`) === "on") return null;
      const text = typed.text(field).slice(0, 5);
      if (/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) return text;
      return typed.refuse(label, "vul een tijd in, of vink 'Weet ik nog niet' aan.");
    };
    details.startTime = time("startTime", "Begintijd");
    details.endTime = time("endTime", "Eindtijd");
    details.breakMinutes = typed.whole("breakMinutes", "Pauze in minuten", 0, MAX_BREAK);
    details.onsiteContactName = line("onsiteContactName", "Bij wie meldt de chef zich") || null;
    details.onsiteContactPhone = line("onsiteContactPhone", "Telefoon op de werkplek", 40) || null;
    address = line("address", "Adres");
  }
  if (asks.orderNumber) details.clientReference = line("clientReference", "Ordernummer", MAX_ORDER_NUMBER) || null;

  const rateHint = line("rateHint", "Tarief-indicatie");
  const notes = typed.text("notes");
  if (notes.length > MAX_NOTES) typed.refuse("Opmerking", `dit is te lang. Het mag hooguit ${MAX_NOTES} tekens zijn.`);

  const problem = typed.problem();
  if (problem) return { problem };

  // Every day that repeats is a request of its own.
  const repeated = until ? expandOccurrences(startDate, freq, until) : [];
  const recurring = repeated.length > 1;
  const days = recurring ? repeated : [startDate];
  if (recurring && endDate && endDate !== startDate) {
    return { problem: "Einddatum: laat dit veld leeg bij een aanvraag die zich herhaalt. Elke keer is één dag." };
  }
  for (const from of recurring ? days : [startDate, endDate || startDate]) {
    const { startTime, endTime } = details;
    const skipped =
      (startTime && skippedTimeMessage(from, startTime)) ||
      (endTime && skippedTimeMessage(startTime && endTime <= startTime ? addDaysToKey(from, 1) : from, endTime));
    if (skipped) return { problem: skipped };
  }
  return { role, segment, startDate, endDate, headcount, freq, until, recurring, days, details, address, rateHint, notes };
}

/** `days`: how many requests it became. A form that arrived before gives the same answer again. */
export async function createPortalRequest(args: {
  client: RequestingClient;
  userId: string;
  form: FormData;
}): Promise<{ ok: true; days: number } | { ok: false; error: string }> {
  const { client, userId, form } = args;
  const asked = readRequest(form);
  if (asked.problem !== undefined) return { ok: false, error: asked.problem };
  const { role, segment, startDate, endDate, headcount, freq, until, recurring, days, details, address, rateHint, notes } = asked;

  const apart = await keptApart(client.email);
  const location = address || client.city;
  const requests = days.map((day, i) => ({
    source: "client_portal",
    clientId: client.id,
    rawPayload: {
      via: "client_portal",
      submittedByClientId: client.id,
      roleNeeded: role,
      segment,
      startDate: day,
      endDate: recurring ? null : endDate,
      headcount,
      notes,
      rateHint,
      ...details,
      ...(recurring && { recurrence: { freq, until, index: i + 1, total: days.length } }),
    },
    companyName: client.companyName,
    contactName: client.contactName,
    email: client.email,
    phone: client.phone,
    roleRequested: role,
    segment: segment || client.segment,
    dateNeeded: !recurring && endDate && endDate !== startDate ? `${startDate} t/m ${endDate}` : day,
    headcount,
    location,
    notes,
    clientReference: details.clientReference ?? null,
    // A client we know: no "new" step.
    status: "triaged" as const,
    ...apart,
  }));

  const audit = await stampFromRequest({
    userId,
    action: "client.portal_request_submitted",
    resource: "client_submissions",
    after: { clientId: client.id, roleNeeded: role, segment, headcount, startDate, endDate, recurring, occurrences: days.length },
  });

  // Within the ids of this client, so nobody can take an id of somebody else.
  const typedId = String(form.get("formId") ?? "");
  const thisForm = `portal-${client.id}-${/^[0-9a-f-]{36}$/.test(typedId) ? typedId : randomUUID()}`;
  const same = createHash("sha256").update(JSON.stringify(requests)).digest("hex").slice(0, 16);
  const stored = await withTx(async (tx): Promise<{ id: string } | "was here" | "sent twice"> => {
    // One at a time for each client: two tabs can send in the same instant.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`portal-request:${client.id}`}, 0))`);
    if (await sentInAnotherForm(tx, client.id, thisForm, same)) return "sent twice";
    for (let turn = 1; ; turn++) {
      const externalIds = requests.map((_, i) => `${thisForm}-${turn}-${same}-${i}`);
      const [made] = await tx
        .insert(clientSubmissions)
        .values(requests.map((request, i) => ({ ...request, externalId: externalIds[i]! })))
        .onConflictDoNothing({ target: [clientSubmissions.source, clientSubmissions.externalId] })
        .returning({ id: clientSubmissions.id });
      if (made) {
        await recordAuditCore({ ...audit, resourceId: made.id }, tx);
        return made;
      }
      // Withdrawn in the meantime, and sent again: then the client does want it.
      if (!(await areClosed(tx, externalIds))) return "was here";
    }
  });
  if (stored === "was here") return { ok: true, days: days.length };
  if (stored === "sent twice") {
    return {
      ok: false,
      error:
        "Precies deze aanvraag heb je het afgelopen uur al verstuurd. Hij staat bij Mijn aanvragen. Heb je nog iemand nodig? Verander dan het aantal personen, of zet in de opmerking wat er anders is.",
    };
  }
  const { id } = stored;
  if (apart) {
    await tellPrivacyAboutReturn({ kind: "client", submissionId: id, source: "/client/request" });
    return { ok: true, days: days.length };
  }

  const roleWords = requestRoleLabel(role);
  const times = requestTimes(details);
  const toldInApp = await tellOffice("client_portal_request", {
    type: "client_portal_request",
    title: `${client.companyName} vraagt personeel aan`,
    body: [
      `${headcount} × ${roleWords}`,
      recurring
        ? `${days.length} keer vanaf ${inWords(startDate)}`
        : endDate && endDate !== startDate
          ? `${inWords(startDate)} t/m ${inWords(endDate)}`
          : inWords(startDate),
      ...(times ? [`tijden: ${times}`] : []),
    ].join(", "),
    // The list shows every day of a request that repeats.
    actionUrl: `/admin/business/inbox${recurring ? "" : `/client/${id}`}`,
    entityType: "client_submission",
    entityId: id,
  }).catch((e) => {
    console.error("[portal-request] office bell failed:", e);
    return false;
  });

  const count = days.length;
  await mailOfficeAboutLead({
    lead: { kind: "client", submissionId: id, name: client.companyName, source: "/client/request" },
    recipients: () => recipientsFor("client_portal_request"),
    subject: `🏨 Portaal-aanvraag${recurring ? ` (${count}×)` : ""}: ${client.companyName} — ${roleWords}`,
    lines: [
      `Klant: ${client.companyName}`,
      `Contactpersoon: ${client.contactName ?? "—"}`,
      `Rol: ${roleWords}`,
      `Segment: ${segment || client.segment || "—"}`,
      `Wanneer: ${
        recurring
          ? `${count}× ${freq === "biweekly" ? "om de week" : "wekelijks"} vanaf ${startDate} t/m ${until}`
          : requests[0]!.dateNeeded
      }`,
      ...requestDetailRows(details).map((row) => `${row.label}: ${row.value}`),
      `Aantal: ${headcount}`,
      `Tarief-hint: ${rateHint || "—"}`,
      `Locatie: ${location ?? "—"}`,
      `Opmerking: ${notes || "—"}`,
      `Bekijk: ${env.NEXT_PUBLIC_APP_URL}/admin/business/inbox`,
    ],
    eventKey: "client_portal_request",
    toldInApp,
  });
  return { ok: true, days: days.length };
}

/** The same request, from another form of this client, that the office still has. */
async function sentInAnotherForm(tx: TxConn, clientId: string, thisForm: string, same: string): Promise<boolean> {
  const rows = await tx
    .select({ id: clientSubmissions.id })
    .from(clientSubmissions)
    .where(
      and(
        eq(clientSubmissions.clientId, clientId),
        eq(clientSubmissions.source, "client_portal"),
        like(clientSubmissions.externalId, `%-${same}-%`),
        notLike(clientSubmissions.externalId, `${thisForm}-%`),
        notInArray(clientSubmissions.status, CLOSED),
        gt(clientSubmissions.createdAt, new Date(Date.now() - SENT_TWICE_MS)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

async function areClosed(tx: TxConn, externalIds: string[]): Promise<boolean> {
  const rows = await tx
    .select({ status: clientSubmissions.status })
    .from(clientSubmissions)
    .where(and(eq(clientSubmissions.source, "client_portal"), inArray(clientSubmissions.externalId, externalIds)));
  return rows.every((row) => CLOSED.includes(row.status));
}
