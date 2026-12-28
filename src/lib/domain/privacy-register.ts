/**
 * Every table with a person in it: one list for erasure (art. 17) and for access (art. 15 / 20).
 *
 * A new table goes on this list, or on NO_PERSON with the reason. `tests/db/privacy-erasure.test.ts`
 * walks through the real database and fails when one is missing.
 *
 * Erasure runs from top to bottom. After that the name, addresses and numbers of the person are
 * taken out of all text that is left, in every table here (`privacy-erasure.ts`).
 */
import { and, asc, eq, getTableColumns, inArray, isNotNull, ne, or, sql, type SQL } from "drizzle-orm";
import { getTableConfig, type PgColumn, type PgTable } from "drizzle-orm/pg-core";

import { TAKEN_BACK } from "@/lib/consent-keys";
import { decryptPii } from "@/lib/crypto";
import { db } from "@/lib/db/client";
import * as t from "@/lib/db/schema";
import { amsterdamDayKey } from "@/lib/dutch-time";

import { ERASED_CHEF, ERASED_USER, literally, mailIs, namePattern, oneOf, type DataSubject } from "./privacy-subject";

type Rows = (p: DataSubject) => SQL | undefined;
type Values = Record<string, unknown>;

export type Rule = {
  table: PgTable;
  /** What it is, in the words of the person. */
  label: string;
  /** The rows about this person; `undefined` when there can be none. */
  rows: Rows;
  /** What happens to them: gone, emptied, or left (then `keep` or `company` says why). */
  erase: "delete" | Values | null;
  /** Rows of somebody else that hold a trace of this person. */
  also?: { rows: Rows; set: (p: DataSubject) => Values }[];
  /** Personal data that stays, and why. With `rows` only those; they stay exactly as they are. */
  keep?: { why: string; basis: string; fiscal?: boolean; rows?: Rows };
  /** Belongs to the company: only the name and address of the person are taken out. */
  company?: true;
  /** Column with the address of a file in storage. The file goes with the row. */
  file?: string;
  /** What a row becomes as long as its file could not be deleted. */
  untilFileIsGone?: Values;
  /** Columns that name whose row it is. Not free text, so another person with this name keeps it. */
  own?: string[];
  /** Never touch the text: proof. */
  asIs?: true;

  /** Name in the export; the name in the schema when it is not given. */
  section?: string;
  /** Columns the person gets to see. None: `hidden` says why. */
  show?: string[] | ((p: DataSubject) => Promise<unknown>);
  /** Which rows the person gets to see, when that is not `rows`. */
  showRows?: Rows;
  /** What is left out of the export, and why. */
  hidden?: string;
};

/* ----- helpers ------------------------------------------------------------- */

/**
 * Empty every column that may be empty, so a column that is added later goes along by itself.
 * Links to other tables and `leave` stay.
 */
function emptied(table: PgTable, set: Values, leave: string[] = []): Values {
  const links = new Set(getTableConfig(table).foreignKeys.flatMap((k) => k.reference().columns.map((c) => c.name)));
  const values: Values = {};
  for (const [key, column] of Object.entries(getTableColumns(table))) {
    if (!column.notNull && !links.has(column.name) && !leave.includes(key)) values[key] = null;
  }
  return { ...values, ...set };
}

const ofChef = (column: PgColumn) => (p: DataSubject) => oneOf(column, p.chefIds);
const ofUser = (column: PgColumn) => (p: DataSubject) => oneOf(column, p.userIds);
const ofClient = (column: PgColumn) => (p: DataSubject) => oneOf(column, p.clientIds);
/** `column` points to a row of `table` that is about this person. */
const under = (column: PgColumn, table: PgTable, id: PgColumn, rows: Rows) => (p: DataSubject) => {
  const where = rows(p);
  return where && sql`${column} in (select ${id} from ${table} where ${where})`;
};

/** Text that says the person's name, address or number, however it is written. */
export function mentionPattern(p: DataSubject, json = false): { words: string | null; numbers: string | null } {
  const words = [
    ...p.names.map((n) => namePattern(n, json)),
    ...p.emails.map((e) => `(?<![a-z0-9._%+-])${literally(e, json)}(?![a-z0-9-])`),
  ];
  const between = String.raw`[\s().-]*`;
  const numbers = p.phones.map(
    (n) => String.raw`(?<!\d)(?:(?:\+|00)?31${between})?(?:0${between})?` + [...n].join(between) + String.raw`(?!\d)`,
  );
  return { words: words.join("|") || null, numbers: numbers.join("|") || null };
}

/** This column mentions the person. */
export function mentions(column: PgColumn, p: DataSubject, json = column.getSQLType() === "jsonb"): SQL | undefined {
  const { words, numbers } = mentionPattern(p, json);
  const pattern = [words, numbers].filter(Boolean).join("|");
  return pattern ? sql`${column}::text ~* ${pattern}` : undefined;
}

/** Decrypt a stored PII ciphertext for the subject's OWN export. Never throws. */
async function safeDecrypt(ct: string | null): Promise<string | null> {
  if (!ct) return null;
  try {
    return await decryptPii(ct);
  } catch {
    return "(versleuteld — neem contact op met kantoor)";
  }
}

const REMOVED = "Verwijderd op verzoek";
const REMOVED_PAYLOAD = { redacted: true, reason: "avg_erasure" };
const FISCAL = {
  basis: "Fiscale bewaarplicht (art. 52 Algemene wet inzake rijksbelastingen) — 7 jaar",
  fiscal: true,
} as const;
const NAMELESS = "Zonder naam, zodat planning en cijfers blijven kloppen";
const PROOF = "Verantwoordingsplicht (art. 5 lid 2 en art. 7 lid 1 AVG)";
const SECURITY_HIDDEN = "Inloggegevens (wachtwoord-hash, 2FA-secret, codes, kalender-token) zijn nooit opgenomen.";
const INTERNAL_HIDDEN =
  "Interne notities en inschattingen van kantoor zijn niet opgenomen. Wil je die ook inzien, vraag er dan apart naar.";
const LOG_HIDDEN =
  "Beveiligings- en verzendlogboeken en ruwe berichten van koppelingen zijn niet opgenomen (interne beveiliging en gegevens van anderen).";

/** The profile as the chef gets it. Named one by one: a new column never leaks by itself. */
const PROFILE_COLUMNS = [
  "fullName", "firstName", "infix", "surname", "initials", "email", "phone",
  "street", "houseNumber", "postcode", "city", "placeOfResidence", "country",
  "dateOfBirth", "gender", "nationality", "idType", "idExpiresAt", "bankAccountHolderName",
  "loonheffingskorting", "stippParticipated", "stippMonths", "workedForClientLast6mo",
  "vakniveau", "segments", "specialties", "yearsExperience", "languages", "bio", "likesMost", "recentVenues",
  "hourlyRateMinCents", "hourlyRateMaxCents", "employmentType", "applyingAs",
  "transportMode", "ownTransport", "travelRadiusKm", "preferences", "avoidPreferences",
  "minStartHour", "availableForEmergency", "availabilityNotes", "whatsappEnabled",
  "averageRating", "ratingCount", "status", "joinedAt", "onboardingStatus", "onboardingCompletedAt", "origin",
] as const satisfies readonly (keyof typeof t.chefs.$inferSelect)[];

/* ----- the list ------------------------------------------------------------ */

const contactRequests = (p: DataSubject) =>
  and(
    oneOf(t.clientChangeRequests.clientId, p.clientIds),
    inArray(t.clientChangeRequests.field, ["contactName", "email", "phone", "billingEmail"]),
  );
const hoursOf: Rows = (p) => or(oneOf(t.shiftHours.chefId, p.chefIds), oneOf(t.shiftHours.clientId, p.clientIds));
const ownHours = ofChef(t.shiftHours.chefId);
const correctionsOf = under(t.shiftHourCorrections.originalShiftHoursId, t.shiftHours, t.shiftHours.id, hoursOf);
const ownCorrections = under(t.shiftHourCorrections.originalShiftHoursId, t.shiftHours, t.shiftHours.id, ownHours);
const claimsOf = ofChef(t.chefExpenseClaims.chefId);
/** Lines on a client's invoice for the work of this chef, and the credit lines that take them back. */
const billedWork: Rows = (p) =>
  or(
    under(t.invoiceLines.shiftHoursId, t.shiftHours, t.shiftHours.id, ownHours)(p),
    under(t.invoiceLines.correctionId, t.shiftHourCorrections, t.shiftHourCorrections.id, ownCorrections)(p),
  );
const ownInvoiceLines: Rows = (p) => or(billedWork(p), under(t.invoiceLines.creditsLineId, t.invoiceLines, t.invoiceLines.id, billedWork)(p));
/** Shifts that name this person as the contact on the work floor. At their own company also when others have the same name. */
const namedOnShift: Rows = (p) =>
  or(
    mentions(t.shifts.onsiteContactName, p),
    and(oneOf(t.shifts.clientId, p.clientIds), oneOf(sql`lower(${t.shifts.onsiteContactName})`, p.sharedNames.map((n) => n.toLowerCase()))),
  );
const contactOnShift: Rows = (p) => or(namedOnShift(p), mentions(t.shifts.onsiteContactPhone, p));
export const requestsOf: Rows = (p) => or(oneOf(t.privacyRequests.userId, p.userIds), mailIs(t.privacyRequests.requesterEmail, p));
const mailsTo: Rows = (p) => or(oneOf(t.emailMessages.userId, p.userIds), mailIs(t.emailMessages.toEmail, p));
/** Chats with the assistant: their own, and every other chat about them. One goes as a whole, because nothing in it may change. */
const threadsOf: Rows = (p) =>
  or(
    oneOf(t.aiThreads.userId, p.userIds),
    sql`${t.aiThreads.id} in (select ${t.aiThreadSubjects.threadId} from ${t.aiThreadSubjects} where ${or(
      and(eq(t.aiThreadSubjects.kind, "chef"), oneOf(t.aiThreadSubjects.subjectId, p.chefIds)),
      and(eq(t.aiThreadSubjects.kind, "client"), oneOf(t.aiThreadSubjects.subjectId, p.clientIds)),
    )})`,
    under(t.aiThreads.id, t.aiThreadMessages, t.aiThreadMessages.threadId, (p) => mentions(t.aiThreadMessages.content, p, true))(p),
  );
const ownThreads = ofUser(t.aiThreads.userId);
/** An undo that would put data of this person back, often only with the id of a placement, note or other row of theirs. */
const undoOf: Rows = (p) => {
  const ids = JSON.stringify([...p.entityIds, ...p.clientIds]);
  return and(
    isNotNull(t.aiActions.undo),
    or(
      mentions(t.aiActions.undo, p),
      sql`exists (select 1 from jsonb_array_elements_text(${ids}::jsonb) theirs where strpos(${t.aiActions.undo}::text, theirs) > 0)`,
    ),
  );
};
/** The lists that all of the office shared, from before `ai_facts` and `office_reminders`. */
const sharedLines = sql`jsonb_array_elements(case when jsonb_typeof(${t.businessSettings.value} -> 'items') = 'array' then ${t.businessSettings.value} -> 'items' else '[]' end)`;

/** What the office remembers about this person, or for them. */
const factsOf: Rows = (p) =>
  or(oneOf(t.aiFacts.chefId, p.chefIds), oneOf(t.aiFacts.clientId, p.clientIds), oneOf(t.aiFacts.personalTo, p.userIds));
/** A rule that counts between another chef and a client. Without it that chef would be sent there again. */
const ruleOfOthers: Rows = (p) =>
  and(eq(t.aiFacts.kind, "rule"), eq(t.aiFacts.status, "active"), sql`(${oneOf(t.aiFacts.chefId, p.chefIds)}) is not true`);
const notesOf: Rows = (p) => or(oneOf(t.dossierNotes.chefId, p.chefIds), oneOf(t.dossierNotes.clientId, p.clientIds));
/** Text columns of these stay with the hours and the money they explain. */
const KEPT_TABLES = ["shift_hours", "shift_hour_corrections", "chef_invoices", "chef_invoice_items", "chef_expense_claims", "invoices", "invoice_payments", "payroll_batches", "betaalbatches", "privacy_requests"];

export const REGISTER: Rule[] = [
  /* What other people and machines wrote down about this person. */
  {
    table: t.notifications,
    label: "Meldingen in het portaal",
    rows: (p) =>
      or(
        oneOf(t.notifications.userId, p.userIds),
        oneOf(t.notifications.entityId, p.entityIds),
        ...p.chefIds.map((id) => sql`${t.notifications.actionUrl} like ${`%${id}%`}`),
      ),
    erase: "delete",
    show: ["title", "body", "createdAt"],
    showRows: ofUser(t.notifications.userId),
  },
  {
    table: t.integrationOutbox,
    label: "Berichten die nog verstuurd worden",
    rows: (p) =>
      or(
        oneOf(sql`${t.integrationOutbox.payloadJson}->>'userId'`, p.userIds),
        and(oneOf(t.integrationOutbox.entityId, p.entityIds), ne(t.integrationOutbox.entityType, "shift_hours")),
      ),
    erase: "delete",
    hidden: LOG_HIDDEN,
  },
  {
    table: t.auditLog,
    label: "Logboek van wijzigingen",
    rows: (p) => and(oneOf(t.auditLog.resourceId, p.entityIds), sql`${t.auditLog.resource} <> all(string_to_array(${KEPT_TABLES.join(",")}, ','))`),
    erase: { before: null, after: null },
    keep: {
      why: "Wie wat deed en wanneer, met het netwerkadres, blijft staan. De inhoud is weg.",
      basis: "Beveiliging en verantwoording (art. 5 lid 2 en art. 32 AVG)",
    },
    hidden: LOG_HIDDEN,
  },
  { table: t.errorLog, label: "Foutmeldingen", rows: ofUser(t.errorLog.userId), erase: "delete", hidden: LOG_HIDDEN },
  {
    table: t.webhooksReceived,
    label: "Ruwe berichten van formulieren en koppelingen",
    rows: (p) => or(mentions(t.webhooksReceived.payload, p), mentions(t.webhooksReceived.headers, p)),
    erase: { payload: REMOVED_PAYLOAD, headers: null, processingError: null },
    hidden: LOG_HIDDEN,
  },
  {
    table: t.emailEvents,
    label: "Verzendgegevens van mails",
    rows: under(t.emailEvents.messageId, t.emailMessages, t.emailMessages.id, mailsTo),
    erase: { payloadJson: REMOVED_PAYLOAD },
    hidden: LOG_HIDDEN,
  },
  {
    table: t.emailMessages,
    label: "Mails die wij stuurden",
    rows: mailsTo,
    erase: { toEmail: `verwijderd@erased.invalid`, providerMessageId: null, error: null },
    own: ["toEmail"],
    show: ["template", "status", "createdAt"],
    hidden: "Alleen e-mails gericht aan jouw adres zijn opgenomen, zonder de verzendgegevens.",
  },
  {
    table: t.inboundMessages,
    label: "Mails die wij kregen",
    rows: (p) =>
      or(
        mailIs(t.inboundMessages.fromEmail, p),
        oneOf(t.inboundMessages.matchedChefId, p.chefIds),
        oneOf(t.inboundMessages.matchedUserId, p.userIds),
      ),
    erase: "delete",
    own: ["fromEmail", "fromName"],
    show: ["subject", "bodyPreview", "createdAt"],
  },
  {
    table: t.dashboardSignalState,
    label: "Weggeklikte seinen op het dashboard",
    rows: (p) =>
      p.entityIds.length
        ? sql`exists (select 1 from jsonb_array_elements_text(${JSON.stringify(p.entityIds)}::jsonb) id where position(id in ${t.dashboardSignalState.signalKey}) > 0)`
        : undefined,
    erase: "delete",
    hidden: INTERNAL_HIDDEN,
  },
  {
    table: t.externalRefs,
    label: "Koppelnummers bij andere systemen",
    rows: (p) => oneOf(t.externalRefs.entityId, p.entityIds),
    erase: "delete",
    keep: {
      why: "Het nummer waarmee je uren in de loonadministratie staan.",
      ...FISCAL,
      rows: (p) => and(eq(t.externalRefs.provider, "payingit"), sql`exists (select 1 from ${t.shiftHours} where ${t.shiftHours.chefId} = ${t.externalRefs.entityId})`, oneOf(t.externalRefs.entityId, p.entityIds)),
    },
    show: ["provider", "externalId"],
  },
  { table: t.contactLogs, label: "Contactmomenten", rows: (p) => and(eq(t.contactLogs.targetType, "chef"), oneOf(t.contactLogs.targetId, p.chefIds)), erase: "delete", show: ["channel", "outcome", "createdAt"], hidden: INTERNAL_HIDDEN },
  { table: t.agendaEvents, label: "Afspraken in de agenda", rows: ofChef(t.agendaEvents.linkedChefId), erase: "delete", show: ["type", "startsAt", "endsAt", "status"], hidden: INTERNAL_HIDDEN },
  {
    table: t.dossierNotes,
    label: "Notities van kantoor",
    rows: (p) => or(notesOf(p), mentions(t.dossierNotes.body, p)),
    erase: "delete",
    show: ["source", "notedOn", "createdAt"],
    showRows: notesOf,
    hidden: INTERNAL_HIDDEN,
  },
  {
    table: t.aiFacts,
    label: "Wat kantoor onthoudt",
    rows: (p) => and(or(factsOf(p), mentions(t.aiFacts.statement, p)), sql`(${ruleOfOthers(p)}) is not true`),
    erase: "delete",
    also: [
      {
        rows: (p) => and(ruleOfOthers(p), mentions(t.aiFacts.statement, p) ?? sql`false`),
        set: () => ({ statement: REMOVED, statementNorm: sql`${t.aiFacts.id}::text`, updatedAt: sql`now()` }),
      },
    ],
    show: (p) =>
      db
        .select({
          kind: t.aiFacts.kind,
          // Only what this person asked to remember; the rest is a note of the office.
          statement: sql<string | null>`case when ${and(eq(t.aiFacts.kind, "preference"), oneOf(t.aiFacts.personalTo, p.userIds))} then ${t.aiFacts.statement} end`,
          createdAt: t.aiFacts.createdAt,
        })
        .from(t.aiFacts)
        .where(factsOf(p))
        .orderBy(asc(t.aiFacts.createdAt)),
    showRows: factsOf,
    hidden: INTERNAL_HIDDEN,
  },
  { table: t.matchIntel, label: "Notities over de samenwerking met klanten", rows: ofChef(t.matchIntel.chefId), erase: "delete", hidden: INTERNAL_HIDDEN },
  { table: t.reminderSends, label: "Verstuurde herinneringen", rows: ofChef(t.reminderSends.chefId), erase: "delete", show: ["channel", "status", "sentAt"] },
  {
    table: t.reminderRules,
    label: "Regels voor herinneringen",
    rows: () => undefined,
    erase: null,
    also: [withoutMe(t.reminderRules.recipients)],
    company: true,
    hidden: INTERNAL_HIDDEN,
  },
  {
    table: t.notificationRoutes,
    label: "Wie welke mail krijgt",
    rows: () => undefined,
    erase: null,
    also: [withoutMe(t.notificationRoutes.recipients)],
    company: true,
    hidden: INTERNAL_HIDDEN,
  },

  /* Applications and requests from the public forms. Before the profiles, which point to them. */
  {
    table: t.chefSubmissions,
    label: "Aanmeldingen als chef",
    rows: (p) =>
      or(
        mailIs(t.chefSubmissions.email, p),
        oneOf(t.chefSubmissions.convertedToChefId, p.chefIds),
        under(t.chefSubmissions.id, t.chefs, t.chefs.sourceSubmissionId, ofChef(t.chefs.id))(p),
      ),
    erase: emptied(t.chefSubmissions, { rawPayload: REMOVED_PAYLOAD }, ["triagedAt", "convertedToChefId"]),
    own: ["fullName", "email", "phone"],
    section: "submissions",
    show: ["fullName", "email", "phone", "rolesRequested", "yearsExperience", "locationPreference", "notes", "street", "houseNumber", "postcode", "transportMode", "preferences", "employmentType", "applyingAs", "origin", "createdAt"],
    hidden: LOG_HIDDEN,
  },
  {
    table: t.clientSubmissions,
    label: "Aanvragen via de website",
    rows: (p) => or(mailIs(t.clientSubmissions.email, p), oneOf(t.clientSubmissions.id, p.entityIds)),
    erase: emptied(t.clientSubmissions, { rawPayload: REMOVED_PAYLOAD }, ["triagedAt", "convertedToClientId", "convertedToShiftId", "cancelledByClientAt"]),
    own: ["companyName", "contactName", "email", "phone"],
    show: ["companyName", "contactName", "email", "phone", "roleRequested", "segment", "dateNeeded", "headcount", "location", "notes", "clientReference", "origin", "createdAt"],
    hidden: "Het formulier zoals het binnenkwam is bij aanvragen niet opgenomen: daarin kunnen de naam en het nummer van een contactpersoon op locatie staan.",
  },

  /* The chef. */
  { table: t.chefAvailability, label: "Beschikbaarheid", section: "availability", rows: ofChef(t.chefAvailability.chefId), erase: "delete", show: ["date", "available", "notes", "source"] },
  {
    table: t.chefFieldValues,
    label: "Antwoorden op eigen vragen in het inschrijfformulier",
    section: "onboardingExtra",
    rows: ofChef(t.chefFieldValues.chefId),
    erase: "delete",
    show: async (p) => {
      const rows = await db.select().from(t.chefFieldValues).where(oneOf(t.chefFieldValues.chefId, p.chefIds));
      return Promise.all(
        rows.map(async (r) => ({
          field: r.fieldKey,
          value:
            r.isEncrypted && r.valueText
              ? await safeDecrypt(r.valueText)
              : (r.valueText ?? r.valueNumber ?? r.valueBoolean ?? r.valueDate ?? r.valueJson ?? null),
        })),
      );
    },
  },
  { table: t.chefClientHistory, label: "Eerdere diensten uit het oude systeem", rows: ofChef(t.chefClientHistory.chefId), erase: "delete", show: ["legacyInvites", "legacyMinutes", "source"], hidden: "Beoordelingen van klanten zijn niet opgenomen, alleen je gemiddelde." },
  { table: t.chefClientPrefs, label: "Voorkeuren voor klanten", rows: ofChef(t.chefClientPrefs.chefId), erase: "delete", show: ["pref", "note", "createdAt"] },
  { table: t.chefEvents, label: "Gebeurtenissen rond je diensten", rows: ofChef(t.chefEvents.chefId), erase: "delete", show: ["eventType", "occurredAt", "responseSeconds"] },
  { table: t.profileChangeRequests, label: "Wijzigingsverzoeken voor je profiel", rows: ofChef(t.profileChangeRequests.chefId), erase: "delete", show: ["field", "currentValue", "proposedValue", "reason", "status", "decisionNotes", "decidedAt"] },
  { table: t.profileSuggestions, label: "Voorstellen voor je profiel uit je cv", rows: ofChef(t.profileSuggestions.chefId), erase: "delete", show: ["field", "currentValue", "proposedValue", "source", "status", "createdAt"] },
  { table: t.profileDataRequests, label: "Vragen om ontbrekende gegevens", rows: ofChef(t.profileDataRequests.chefId), erase: "delete", show: ["requestType", "requestedFields", "channel", "sentTo", "sentAt", "completedAt"] },
  { table: t.shiftInterests, label: "Diensten waar je interesse in had", rows: ofChef(t.shiftInterests.chefId), erase: "delete", show: ["createdAt", "withdrawnAt"] },
  { table: t.shiftSignals, label: "Meldingen rond een dienst", rows: ofChef(t.shiftSignals.chefId), erase: "delete", show: ["kind", "detail", "createdAt"] },
  { table: t.shiftArrivalChecks, label: "Aankomstmeldingen", rows: ofChef(t.shiftArrivalChecks.chefId), erase: "delete", show: ["status", "activatedAt", "nearbyConfirmedAt", "stoppedAt"] },
  { table: t.shiftHourReviews, label: "Wat je over een dienst vertelde", rows: ofChef(t.shiftHourReviews.chefId), erase: "delete", show: ["workedPlannedRole", "workedExtraHours", "gotBreak", "asDescribed", "issueNote", "wouldReturn", "createdAt"] },
  {
    table: t.chefDocuments,
    label: "Documenten",
    section: "documentList",
    rows: ofChef(t.chefDocuments.chefId),
    erase: "delete",
    file: "r2Key",
    untilFileIsGone: { filename: REMOVED, mimeType: null, rejectionReason: null, clientVisible: false, deletedAt: sql`now()` },
    show: ["type", "filename", "status", "rejectionReason", "expiresAt", "createdAt"],
  },
  {
    table: t.chefVacationRequests,
    label: "Verlof en vakantiegeld",
    rows: ofChef(t.chefVacationRequests.chefId),
    erase: "delete",
    keep: {
      why: "Vakantiegeld dat is toegekend, hoort bij de loonadministratie.",
      ...FISCAL,
      rows: (p) => and(oneOf(t.chefVacationRequests.chefId, p.chefIds), eq(t.chefVacationRequests.kind, "payout"), eq(t.chefVacationRequests.status, "approved")),
    },
    show: ["kind", "amountCents", "startDate", "endDate", "note", "status", "decisionNote", "createdAt"],
  },
  {
    table: t.chefExpenseClaims,
    label: "Declaraties",
    rows: claimsOf,
    erase: "delete",
    keep: {
      why: "Declaraties die zijn goedgekeurd of betaald, met de bon, horen bij de administratie.",
      ...FISCAL,
      rows: (p) =>
        and(
          claimsOf(p),
          or(
            eq(t.chefExpenseClaims.status, "approved"),
            isNotNull(t.chefExpenseClaims.settledOutsideAt),
            isNotNull(t.chefExpenseClaims.invoiceLineId),
            sql`exists (select 1 from ${t.payrollBatchLines} where ${t.payrollBatchLines.expenseClaimId} = ${t.chefExpenseClaims.id})`,
            sql`exists (select 1 from ${t.chefInvoiceItems} where ${t.chefInvoiceItems.expenseClaimId} = ${t.chefExpenseClaims.id})`,
          ),
        ),
    },
    file: "receiptR2Key",
    untilFileIsGone: { description: null, decisionNote: null },
    show: ["category", "amountCents", "description", "status", "decisionNote", "settledOutsideAt", "createdAt"],
  },
  {
    table: t.chefInvoices,
    label: "Eigen facturen",
    rows: ofChef(t.chefInvoices.chefId),
    erase: "delete",
    keep: {
      why: "Facturen die je instuurde, horen bij onze administratie.",
      ...FISCAL,
      rows: (p) =>
        and(
          oneOf(t.chefInvoices.chefId, p.chefIds),
          or(
            inArray(t.chefInvoices.status, ["submitted", "approved", "paid"]),
            sql`exists (select 1 from ${t.betaalbatchRegels} where ${t.betaalbatchRegels.chefInvoiceId} = ${t.chefInvoices.id})`,
            sql`exists (select 1 from ${t.chefInvoiceItems} where ${t.chefInvoiceItems.chefInvoiceId} = ${t.chefInvoices.id})`,
          ),
        ),
    },
    file: "invoiceR2Key",
    untilFileIsGone: { reference: null, note: null, decisionNote: null, approvalReason: null },
    show: ["reference", "amountCents", "vatCents", "periodFrom", "periodTo", "note", "status", "decisionNote", "submittedAt", "paidAt", "createdAt"],
    hidden: INTERNAL_HIDDEN,
  },
  {
    table: t.chefInvoiceItems,
    label: "Werk op je eigen facturen",
    rows: under(t.chefInvoiceItems.chefInvoiceId, t.chefInvoices, t.chefInvoices.id, ofChef(t.chefInvoices.chefId)),
    erase: null,
    keep: { why: "Voor welk werk een factuur is betaald, hoort bij onze administratie.", ...FISCAL },
    show: ["amountCents", "createdAt"],
  },
  {
    table: t.ratings,
    label: "Beoordelingen",
    section: "ratingSummary",
    rows: ofChef(t.ratings.chefId),
    erase: { comment: null, tags: [] },
    keep: { why: "Alleen het aantal sterren, zonder naam of tekst.", basis: NAMELESS },
    show: async (p) => {
      const [row] = await db
        .select({ averageRating: t.chefs.averageRating, ratingCount: t.chefs.ratingCount })
        .from(t.chefs)
        .where(oneOf(t.chefs.id, p.chefIds));
      return row && { ...row, note: "Losse beoordelingen, met de naam en tekst van een ander, delen we niet." };
    },
    hidden: "Losse beoordelingen (schrijver en tekst) zijn niet opgenomen: dat zijn ook gegevens van een ander.",
  },
  {
    table: t.placementComments,
    label: "Berichten bij een dienst",
    section: "comments",
    rows: (p) =>
      or(
        oneOf(t.placementComments.authorUserId, p.userIds),
        under(t.placementComments.placementId, t.placements, t.placements.id, ofChef(t.placements.chefId))(p),
      ),
    erase: "delete",
    show: ["body", "authorKind", "createdAt"],
    showRows: (p) =>
      or(
        oneOf(t.placementComments.authorUserId, p.userIds),
        and(
          eq(t.placementComments.visibility, "chef_visible"),
          under(t.placementComments.placementId, t.placements, t.placements.id, ofChef(t.placements.chefId))(p),
        ),
      ),
    hidden: INTERNAL_HIDDEN,
  },
  {
    table: t.escalations,
    label: "Problemen bij een dienst",
    rows: (p) =>
      or(
        ...[t.escalations.placementId, t.escalations.replacementPlacementId].map((c) =>
          under(c, t.placements, t.placements.id, ofChef(t.placements.chefId))(p),
        ),
      ),
    erase: { reason: REMOVED, resolutionNotes: null },
    hidden: INTERNAL_HIDDEN,
  },
  {
    table: t.placements,
    label: "Diensten",
    rows: ofChef(t.placements.chefId),
    erase: { notes: null, declineReason: null, cancelReason: null, matchScore: null, chefReturnSignal: null, changedFrom: null, beforeDraft: null },
    keep: { why: "Dat er een chef was ingepland, zonder naam.", basis: NAMELESS },
    show: (p) =>
      db
        .select({
          placementStatus: t.placements.status,
          shiftStartsAt: t.shifts.startsAt,
          shiftEndsAt: t.shifts.endsAt,
          role: t.shifts.roleNeeded,
          city: t.shifts.city,
          declineReason: t.placements.declineReason,
          cancelReason: t.placements.cancelReason,
          changedFrom: t.placements.changedFrom,
        })
        .from(t.placements)
        .innerJoin(t.shifts, eq(t.placements.shiftId, t.shifts.id))
        .where(oneOf(t.placements.chefId, p.chefIds)),
    hidden: INTERNAL_HIDDEN,
  },
  {
    table: t.chefMetricsDaily,
    label: "Dagcijfers",
    rows: ofChef(t.chefMetricsDaily.chefId),
    erase: null,
    keep: { why: "Alleen getallen, zonder naam.", basis: NAMELESS },
    show: ["snapshotDate", "hoursWorkedMinutes", "payCents", "completedShifts", "proposalsAccepted", "proposalsRejected", "cancellations"],
  },
  {
    table: t.chefs,
    label: "Chefprofiel",
    section: "profile",
    rows: ofChef(t.chefs.id),
    // The row stays, without a name: hours and payments point to it.
    erase: emptied(t.chefs, {
      fullName: ERASED_CHEF,
      status: "archived",
      whatsappEnabled: false,
      availableForEmergency: false,
      payingitEmployeeId: sql`case when exists (select 1 from ${t.shiftHours} where ${t.shiftHours.chefId} = ${t.chefs.id}) then ${t.chefs.payingitEmployeeId} end`,
      deletedAt: sql`coalesce(${t.chefs.deletedAt}, now())`,
      updatedAt: sql`now()`,
    }),
    own: ["fullName", "email", "phone", "firstName", "surname", "bankAccountHolderName"],
    show: async (p) => {
      const rows = await db.select().from(t.chefs).where(oneOf(t.chefs.id, p.chefIds));
      const profiles = await Promise.all(
        rows.map(async (chef) => ({
          ...Object.fromEntries(PROFILE_COLUMNS.map((key) => [key, chef[key]])),
          bsn: await safeDecrypt(chef.bsnEncrypted),
          iban: await safeDecrypt(chef.ibanEncrypted),
          idNumber: await safeDecrypt(chef.idNumberEncrypted),
        })),
      );
      return profiles.length > 1 ? profiles : profiles[0];
    },
    hidden: INTERNAL_HIDDEN,
  },

  /* The contact person of a client. The company itself stays a client. */
  {
    table: t.clientContacts,
    label: "Contactpersoon bij een klant",
    section: "contact",
    rows: (p) => mailIs(t.clientContacts.email, p),
    erase: "delete",
    own: ["name", "email", "phone"],
    show: ["name", "email", "phone", "title", "role"],
    hidden: "Andere contactpersonen bij dezelfde klant zijn niet opgenomen (alleen jouw eigen contactgegevens).",
  },
  {
    table: t.clientChangeRequests,
    label: "Wijzigingsverzoeken voor het bedrijf",
    section: "changeRequests",
    rows: contactRequests,
    erase: { currentValue: null, proposedValue: null, reason: null, decisionNotes: null },
    company: true,
    show: ["field", "currentValue", "proposedValue", "reason", "status", "decisionNotes", "createdAt"],
    showRows: ofClient(t.clientChangeRequests.clientId),
  },
  { table: t.clientShiftChangeRequests, label: "Wijzigingsverzoeken voor diensten", section: "shiftChangeRequests", rows: ofClient(t.clientShiftChangeRequests.clientId), erase: null, company: true, show: ["kind", "reason", "proposedChange", "shownCostPercent", "shownCostCents", "status", "decisionNotes", "createdAt"] },
  {
    table: t.shifts,
    label: "Aangevraagde diensten",
    rows: ofClient(t.shifts.clientId),
    erase: null,
    also: [{ rows: contactOnShift, set: () => ({ onsiteContactName: null, onsiteContactPhone: null }) }],
    company: true,
    show: (p) => {
      const me = contactOnShift(p);
      // The contact of another shift is somebody else, and so is another name with the general number.
      const when = (is: SQL | undefined, column: PgColumn) => sql<string | null>`case when ${is ?? sql`false`} then ${column} end`;
      return db
        .select({
          startsAt: t.shifts.startsAt,
          endsAt: t.shifts.endsAt,
          roleNeeded: t.shifts.roleNeeded,
          city: t.shifts.city,
          headcount: t.shifts.headcount,
          status: t.shifts.status,
          clientReference: t.shifts.clientReference,
          onsiteContactName: when(namedOnShift(p), t.shifts.onsiteContactName),
          onsiteContactPhone: when(me, t.shifts.onsiteContactPhone),
        })
        .from(t.shifts)
        .where(or(oneOf(t.shifts.clientId, p.clientIds), me))
        .orderBy(asc(t.shifts.createdAt));
    },
    hidden: INTERNAL_HIDDEN,
  },
  { table: t.shiftTemplates, label: "Vaste diensten", section: "templates", rows: ofClient(t.shiftTemplates.clientId), erase: null, company: true, show: ["roleNeeded", "dayOfWeek", "startsAtTime", "endsAtTime", "headcount", "active"], hidden: INTERNAL_HIDDEN },
  { table: t.shiftTemplateExceptions, label: "Uitzonderingen op vaste diensten", rows: () => undefined, erase: null, company: true, hidden: INTERNAL_HIDDEN },
  { table: t.clientDocuments, label: "Documenten van het bedrijf", rows: ofClient(t.clientDocuments.clientId), erase: null, company: true, show: ["type", "filename", "createdAt"] },
  {
    table: t.dataProcessingAgreements,
    label: "Verwerkersovereenkomst van het bedrijf",
    rows: ofClient(t.dataProcessingAgreements.clientId),
    erase: null,
    keep: { why: "Een getekende overeenkomst tussen twee bedrijven.", basis: "Uitvoering van de overeenkomst en bewijs (art. 28 AVG)" },
    show: ["version", "acceptedAt"],
  },
  {
    table: t.clients,
    label: "Klantprofiel",
    section: "clientProfile",
    rows: ofClient(t.clients.id),
    erase: { contactName: null, email: null, phone: null, billingEmail: null, notes: null, origin: null, updatedAt: sql`now()` },
    also: [
      {
        rows: (p) => or(...p.chefIds.map((id) => sql`${id} = any(${t.clients.favoriteChefIds}) or ${id} = any(${t.clients.blockedChefIds})`)),
        set: (p) => ({ favoriteChefIds: without(t.clients.favoriteChefIds, p.chefIds), blockedChefIds: without(t.clients.blockedChefIds, p.chefIds) }),
      },
      { rows: (p) => mailIs(t.clients.billingEmail, p), set: () => ({ billingEmail: null }) },
    ],
    company: true,
    own: ["companyName", "contactName", "email", "phone", "billingEmail", "handelsnaam", "holdingName", "website"],
    show: ["companyName", "contactName", "email", "phone", "kvk", "btw", "billingEmail", "paymentTermsDays", "segment", "shiftAddress", "billingAddress", "status", "joinedAt", "origin"],
    hidden: INTERNAL_HIDDEN,
  },

  /* Hours and money: seven years. */
  {
    table: t.shiftHours,
    label: "Gewerkte uren",
    section: "hours",
    rows: hoursOf,
    erase: null,
    keep: { why: "Gewerkte uren zijn loon-/factuuradministratie en mogen niet worden gewist.", ...FISCAL },
    show: ["startedAt", "endedAt", "breakMinutes", "workedMinutes", "chefRateCents", "chefNotes", "status", "createdAt"],
    showRows: ownHours,
    hidden: "Bij uren zijn klant-/admin-notities, de reden van een akkoord zonder handtekening, het klanttarief (marge) en de identiteit van de ondertekenaar weggelaten.",
  },
  {
    table: t.shiftHourCorrections,
    label: "Correcties op uren",
    rows: correctionsOf,
    erase: null,
    keep: { why: "Correcties op loonregels zijn onderdeel van de financiële administratie.", ...FISCAL },
    show: [
      "correctionType", "reason", "deltaWorkedMinutes", "deltaChefAmountCents",
      "newStartedAt", "newEndedAt", "newBreakMinutes", "newWorkedMinutes", "newChefRateCents", "newChefSurchargeCents",
      "status", "createdAt",
    ],
    showRows: ownCorrections,
    hidden: "Bij correcties op uren is het klanttarief (marge) weggelaten.",
  },
  {
    table: t.shiftHourSurcharges,
    label: "Toeslagen op uren",
    rows: under(t.shiftHourSurcharges.shiftHoursId, t.shiftHours, t.shiftHours.id, hoursOf),
    erase: null,
    keep: { why: "Toeslagen horen bij de uren in de loonadministratie.", ...FISCAL },
    show: ["label", "minutes", "chefPctBps", "chefAmountCents"],
    showRows: under(t.shiftHourSurcharges.shiftHoursId, t.shiftHours, t.shiftHours.id, ownHours),
  },
  {
    table: t.payrollBatchLines,
    label: "Regels in de loonadministratie",
    rows: (p) =>
      or(
        under(t.payrollBatchLines.shiftHoursId, t.shiftHours, t.shiftHours.id, hoursOf)(p),
        under(t.payrollBatchLines.expenseClaimId, t.chefExpenseClaims, t.chefExpenseClaims.id, claimsOf)(p),
        under(t.payrollBatchLines.correctionId, t.shiftHourCorrections, t.shiftHourCorrections.id, correctionsOf)(p),
      ),
    erase: null,
    keep: { why: "Uitbetaalde/gefactureerde loonregels horen bij de financiële administratie.", ...FISCAL },
    show: ["amountCents", "status", "createdAt"],
    showRows: (p) =>
      or(
        under(t.payrollBatchLines.shiftHoursId, t.shiftHours, t.shiftHours.id, ownHours)(p),
        under(t.payrollBatchLines.expenseClaimId, t.chefExpenseClaims, t.chefExpenseClaims.id, claimsOf)(p),
        under(t.payrollBatchLines.correctionId, t.shiftHourCorrections, t.shiftHourCorrections.id, ownCorrections)(p),
      ),
  },
  {
    table: t.betaalbatchRegels,
    label: "Betalingen",
    rows: ofChef(t.betaalbatchRegels.chefId),
    erase: null,
    keep: { why: "Aan wie, op welke rekening en hoeveel er is betaald.", ...FISCAL },
    own: ["naamSnapshot"],
    show: ["bedragCents", "omschrijving", "naamSnapshot", "createdAt"],
  },
  {
    table: t.invoiceLines,
    label: "Regels op facturen aan klanten",
    rows: (p) => or(ownInvoiceLines(p), under(t.invoiceLines.invoiceId, t.invoices, t.invoices.id, ofClient(t.invoices.clientId))(p)),
    erase: null,
    keep: { why: "Een verstuurde factuur mag niet meer veranderen; er staan een naam en uren op.", ...FISCAL },
    own: ["chefName"],
    show: ["chefName", "shiftDate", "workedMinutes"],
    showRows: ownInvoiceLines,
  },
  {
    table: t.invoices,
    label: "Facturen aan het bedrijf",
    rows: ofClient(t.invoices.clientId),
    erase: null,
    keep: { why: "Een verstuurde factuur mag niet meer veranderen.", ...FISCAL },
    own: ["billToName", "billToEmail", "seller"],
    show: ["number", "status", "billToName", "billToEmail", "clientReference", "issueDate", "dueDate", "totalCents"],
    hidden: INTERNAL_HIDDEN,
  },
  {
    table: t.invoicePayments,
    label: "Betalingen van het bedrijf",
    rows: under(t.invoicePayments.invoiceId, t.invoices, t.invoices.id, ofClient(t.invoices.clientId)),
    erase: null,
    keep: { why: "Wat er op een factuur is betaald en wanneer.", ...FISCAL },
    show: ["amountCents", "receivedOn", "createdAt"],
    hidden: INTERNAL_HIDDEN,
  },

  /* The login. */
  { table: t.authAccounts, label: "Gekoppelde inlogdiensten", rows: ofUser(t.authAccounts.userId), erase: "delete", show: ["provider"], hidden: SECURITY_HIDDEN },
  { table: t.authSessions, label: "Sessies", rows: ofUser(t.authSessions.userId), erase: "delete", hidden: SECURITY_HIDDEN },
  { table: t.authVerificationTokens, label: "Inloglinks", rows: (p) => mailIs(t.authVerificationTokens.identifier, p), erase: "delete", hidden: SECURITY_HIDDEN },
  { table: t.userRecoveryCodes, label: "Herstelcodes", rows: ofUser(t.userRecoveryCodes.userId), erase: "delete", hidden: SECURITY_HIDDEN },
  { table: t.recoveryIntents, label: "Herstelverzoeken", rows: ofUser(t.recoveryIntents.userId), erase: "delete", hidden: SECURITY_HIDDEN },
  { table: t.pushSubscriptions, label: "Apparaten die meldingen krijgen", rows: ofUser(t.pushSubscriptions.userId), erase: "delete", show: ["userAgent", "createdAt", "lastSeenAt"], hidden: SECURITY_HIDDEN },
  { table: t.notificationPrefs, label: "Voorkeuren voor meldingen", rows: ofUser(t.notificationPrefs.userId), erase: "delete", show: ["prefs"] },
  { table: t.userSettings, label: "Instellingen", rows: ofUser(t.userSettings.userId), erase: "delete", show: ["prefs"] },
  { table: t.officeReminders, label: "Eigen herinneringen", rows: ofUser(t.officeReminders.userId), erase: "delete", show: ["body", "dueAt", "wholeDay", "doneAt", "remindedAt", "createdAt"] },
  { table: t.savedSearches, label: "Bewaarde zoekopdrachten", rows: ofUser(t.savedSearches.ownerUserId), erase: "delete", show: ["label", "query"] },
  { table: t.userRoles, label: "Rollen", rows: ofUser(t.userRoles.userId), erase: "delete", show: ["grantedAt"] },
  { table: t.userPermissions, label: "Rechten", rows: ofUser(t.userPermissions.userId), erase: "delete", show: ["resource", "action", "effect"] },
  { table: t.inboxAccess, label: "Toegang tot postvakken", rows: ofUser(t.inboxAccess.userId), erase: "delete", show: ["createdAt"] },
  { table: t.boardReactions, label: "Reacties op het prikbord", rows: ofUser(t.boardReactions.userId), erase: "delete", show: ["emoji", "createdAt"] },
  { table: t.boardPosts, label: "Berichten op het prikbord", rows: ofUser(t.boardPosts.authorId), erase: null, company: true, show: ["body", "createdAt"] },
  { table: t.aiConversations, label: "Gesprekken met de assistent", rows: ofUser(t.aiConversations.userId), erase: "delete", show: ["surface", "messages", "createdAt"] },
  {
    table: t.aiActions,
    label: "Wat de assistent deed of klaarzette",
    rows: (p) => or(oneOf(t.aiActions.userId, p.userIds), under(t.aiActions.threadId, t.aiThreads, t.aiThreads.id, threadsOf)(p), undoOf(p)),
    erase: { input: null, preview: null, result: null, fingerprint: null, undo: null },
    keep: { why: "Wie wat goedkeurde en wanneer blijft staan. De inhoud is weg.", basis: PROOF },
    show: (p) =>
      db
        .select({
          preview: t.aiActions.preview,
          status: t.aiActions.status,
          // The sentence on the screen. The rest of the result is for Claude.
          outcome: sql`${t.aiActions.result} ->> 'outcome'`,
          startedAt: t.aiActions.startedAt,
          finishedAt: t.aiActions.finishedAt,
        })
        .from(t.aiActions)
        .where(and(oneOf(t.aiActions.userId, p.userIds), isNotNull(t.aiActions.preview))),
  },
  // Takes its messages and subjects along. The text in those is what finds the thread, so it goes first.
  { table: t.aiThreads, label: "Gesprekken met de assistent", rows: threadsOf, erase: "delete", show: ["surface", "createdAt", "lastUsedAt"], showRows: ownThreads },
  {
    table: t.aiThreadMessages,
    label: "Berichten in gesprekken met de assistent",
    rows: under(t.aiThreadMessages.threadId, t.aiThreads, t.aiThreads.id, threadsOf),
    erase: "delete",
    show: ["role", "display", "createdAt"],
    showRows: (p) => and(under(t.aiThreadMessages.threadId, t.aiThreads, t.aiThreads.id, ownThreads)(p), isNotNull(t.aiThreadMessages.display)),
  },
  {
    table: t.aiThreadSubjects,
    label: "Over wie een gesprek met de assistent gaat",
    rows: under(t.aiThreadSubjects.threadId, t.aiThreads, t.aiThreads.id, threadsOf),
    erase: "delete",
    hidden: "Gesprekken van kantoor met de assistent zijn niet opgenomen. Wil je die ook inzien, vraag er dan apart naar.",
  },
  { table: t.aiFeedback, label: "Reacties op de assistent", rows: ofUser(t.aiFeedback.userId), erase: "delete", show: ["verdict", "question", "answer", "createdAt"] },
  {
    table: t.aiMemoryProposals,
    label: "Wat de assistent wilde onthouden",
    rows: (p) => or(oneOf(t.aiMemoryProposals.userId, p.userIds), mentions(t.aiMemoryProposals.fact, p)),
    erase: "delete",
    show: ["fact", "status", "createdAt"],
    showRows: ofUser(t.aiMemoryProposals.userId),
  },
  {
    table: t.businessSettings,
    label: "Wat de assistent heeft onthouden",
    // `ai_memory_seen`: up to which message the nightly job read what this person typed.
    rows: (p) => oneOf(t.businessSettings.key, p.userIds.flatMap((id) => [`owner_memory:${id}`, `ai_memory_seen:${id}`])),
    erase: "delete",
    also: [
      {
        rows: (p) =>
          and(
            inArray(t.businessSettings.key, ["owner_memory", "owner_reminders"]),
            sql`exists (select 1 from ${sharedLines} line where ${oneOf(sql`line ->> 'userId'`, p.userIds)})`,
          ),
        set: (p) => ({
          value: sql`jsonb_set(${t.businessSettings.value}, '{items}', (
            select coalesce(jsonb_agg(line order by n), '[]') from ${sharedLines} with ordinality as lines(line, n)
            where (${oneOf(sql`line ->> 'userId'`, p.userIds)}) is not true))`,
        }),
      },
    ],
    show: ["value"],
  },
  {
    table: t.consentLog,
    label: "Toestemmingen",
    section: "consent",
    rows: ofUser(t.consentLog.userId),
    erase: null,
    asIs: true,
    keep: { why: "Bewijs dat je toestemming gaf of weer introk, met datum en netwerkadres.", basis: PROOF },
    show: async (p) => {
      const rows = await db
        .select()
        .from(t.consentLog)
        .where(oneOf(t.consentLog.userId, p.userIds))
        .orderBy(asc(t.consentLog.acceptedAt));
      return rows.map(({ documentKey, acceptedAt, ip, userAgent }) => ({
        documentKey: documentKey.replace(TAKEN_BACK, ""),
        answer: documentKey.endsWith(TAKEN_BACK) ? "Akkoord ingetrokken" : "Akkoord gegeven",
        at: acceptedAt,
        ip,
        userAgent,
      }));
    },
  },
  {
    table: t.users,
    label: "Account",
    section: "account",
    rows: ofUser(t.users.id),
    erase: emptied(t.users, {
      // email is NOT NULL + UNIQUE + must equal lower(email) — derive from id.
      email: sql`lower('deleted-' || ${t.users.id} || '@erased.invalid')`,
      name: ERASED_USER,
      status: "disabled",
      totpEnabled: false,
      // Ends every open session.
      permissionsVersion: sql`${t.users.permissionsVersion} + 1`,
      updatedAt: sql`now()`,
    }),
    own: ["name", "email"],
    show: ["email", "name", "createdAt"],
    hidden: SECURITY_HIDDEN,
  },

  /* The request itself. */
  {
    table: t.privacyRequests,
    label: "Privacyverzoeken",
    section: "privacyRequests",
    rows: requestsOf,
    // The package with a copy of everything goes; that it was asked for and given stays.
    erase: { responseFileKey: null, responseFileUrl: null },
    asIs: true,
    keep: { why: "Bewijs dat we je verzoek kregen en afhandelden, met je naam en adres.", basis: PROOF },
    file: "responseFileKey",
    untilFileIsGone: {},
    show: ["type", "status", "requesterName", "requesterEmail", "requesterPhone", "rawRequestText", "reason", "decisionNotes", "createdAt", "dueDate"],
    hidden: INTERNAL_HIDDEN,
  },
  {
    table: t.privacyRequestMessages,
    label: "Berichten over je privacyverzoek",
    rows: under(t.privacyRequestMessages.privacyRequestId, t.privacyRequests, t.privacyRequests.id, requestsOf),
    erase: null,
    asIs: true,
    keep: { why: "Wat we over je verzoek afspraken.", basis: PROOF },
    show: ["direction", "channel", "body", "createdAt"],
    showRows: (p) => and(ne(t.privacyRequestMessages.direction, "internal_note"), under(t.privacyRequestMessages.privacyRequestId, t.privacyRequests, t.privacyRequests.id, requestsOf)(p)),
    hidden: INTERNAL_HIDDEN,
  },
  {
    table: t.privacyErasureTombstones,
    label: "Bewijs van verwijdering",
    rows: (p) =>
      or(
        oneOf(t.privacyErasureTombstones.originalUserId, p.userIds),
        oneOf(t.privacyErasureTombstones.originalChefId, p.chefIds),
        oneOf(t.privacyErasureTombstones.originalClientId, p.clientIds),
      ),
    erase: null,
    asIs: true,
    keep: { why: "Een versleuteld merkteken, zodat een back-up je gegevens niet terugzet.", basis: PROOF },
    hidden: LOG_HIDDEN,
  },
];

/** Tables without rows about a person, and why. A name in their notes is taken out as well. */
export const NO_PERSON: { table: PgTable; why: string }[] = [
  { table: t.roles, why: "vaste lijst" },
  { table: t.permissions, why: "vaste lijst" },
  { table: t.rolePermissions, why: "vaste lijst" },
  { table: t.forms, why: "de vragen, niet de antwoorden" },
  { table: t.formSections, why: "de vragen, niet de antwoorden" },
  { table: t.formFields, why: "de vragen, niet de antwoorden" },
  { table: t.surchargeRules, why: "regels voor toeslagen" },
  { table: t.retentionPolicies, why: "bewaartermijnen" },
  { table: t.inboxes, why: "postvakken van het bedrijf" },
  { table: t.integrationConnections, why: "koppelingen van het bedrijf" },
  { table: t.integrationRuns, why: "aantallen per keer dat een koppeling liep" },
  { table: t.backupRuns, why: "wanneer er een back-up is gemaakt; wat erin zit staat in backup-erasure-policy.md" },
  { table: t.restoreDrills, why: "wanneer een back-up is getest" },
  { table: t.rateLimits, why: "versleutelde sleutels die na een week weg zijn" },
  { table: t.payrollBatches, why: "totalen; de regels staan apart op de lijst" },
  { table: t.betaalbatches, why: "totalen; de regels staan apart op de lijst" },
  { table: t.clientMetricsDaily, why: "cijfers van een bedrijf" },
  { table: t.legacyClientTotals, why: "cijfers van een bedrijf" },
  { table: t.legacyOpsMonths, why: "cijfers per maand" },
  { table: t.boardPostImages, why: "foto's van het bedrijf op het prikbord" },
  { table: t.aiPromptSnapshots, why: "de vaste opdracht aan de assistent, voor iedereen gelijk" },
];

/** The array without these values. */
function without(column: PgColumn, values: string[]): SQL {
  return values.reduce<SQL>((array, value) => sql`array_remove(${array}, ${value})`, sql`${column}`);
}
function withoutMe(column: PgColumn): { rows: Rows; set: (p: DataSubject) => Values } {
  const key = Object.entries(getTableColumns(column.table as PgTable)).find(([, c]) => c === column)![0];
  const others = (p: DataSubject) => sql`array(select r from unnest(${column}) r where ${oneOf(sql`lower(r)`, p.emails)} is not true)`;
  return {
    rows: (p) => (p.emails.length ? sql`exists (select 1 from unnest(${column}) r where ${oneOf(sql`lower(r)`, p.emails)})` : undefined),
    set: (p) => ({ [key]: others(p) }),
  };
}

/* ----- what of this is about one person ------------------------------------ */

/** Rows that stay exactly as they are. */
export function untouched(rule: Rule, p: DataSubject): SQL | undefined {
  if (rule.keep?.rows) return rule.keep.rows(p);
  return rule.keep && rule.erase === null ? rule.rows(p) : undefined;
}

export type Found = { rule: Rule; name: string; erase: number; keep: number; latest: Date | null };

/** How many rows of each table would go and how many stay. Only tables with something in them. */
export async function findRows(p: DataSubject): Promise<Found[]> {
  const parts = REGISTER.flatMap((rule, i) => {
    const rows = rule.rows(p);
    if (!rows) return [];
    const stay = untouched(rule, p) ?? sql`false`;
    const created = getTableColumns(rule.table).createdAt;
    return sql`
      select ${sql.raw(String(i))} as i,
        count(*) filter (where (${stay}) is not true)::int as erase,
        count(*) filter (where ${stay})::int as keep,
        ${created ? sql`max(${created}) filter (where ${stay})` : sql`null`}::text as latest
      from ${rule.table} where ${rows}`;
  });
  if (parts.length === 0) return [];
  const { rows } = await db.execute(sql.join(parts, sql` union all `));
  return rows
    .map((r) => {
      const rule = REGISTER[Number(r.i)]!;
      return {
        rule,
        name: getTableConfig(rule.table).name,
        erase: Number(r.erase),
        keep: Number(r.keep),
        latest: r.latest ? new Date(String(r.latest)) : null,
      };
    })
    .filter((f) => f.erase + f.keep > 0);
}

/** Aggregated hold (per table) — what the law makes us keep, and until when. */
export type LegalHold = {
  entityType: string;
  label: string;
  count: number;
  reason: string;
  legalBasis: string;
  /** Latest retain-until across the held rows (null if unknown). */
  retainUntil: Date | null;
};

/** The seven years start at the end of the financial year. */
export function legalHolds(found: Found[]): LegalHold[] {
  const year = (d: Date | null) => (d ? Number(amsterdamDayKey(d).slice(0, 4)) : 0);
  const last = Math.max(...found.map((f) => year(f.latest)));
  return found
    .filter((f) => f.rule.keep?.fiscal && f.keep > 0)
    .map((f) => ({
      entityType: f.name,
      label: f.rule.label,
      count: f.keep,
      reason: f.rule.keep!.why,
      legalBasis: f.rule.keep!.basis,
      retainUntil: last > 0 ? new Date(Date.UTC((year(f.latest) || last) + 7, 11, 31)) : null,
    }));
}

/** What else stays, for another reason than the tax rules. */
export function otherwiseKept(found: Found[]): { label: string; why: string }[] {
  return found
    .filter((f) => f.rule.keep && !f.rule.keep.fiscal)
    .map((f) => ({ label: f.rule.label, why: f.rule.keep!.why }));
}

/** What the person gets to see, by the same list. */
export async function readSections(p: DataSubject): Promise<{ key: string; label: string; data: unknown }[]> {
  const sections = [];
  for (const rule of REGISTER) {
    if (!rule.show) continue;
    const where = (rule.showRows ?? rule.rows)(p);
    if (!where) continue;
    let data: unknown;
    if (typeof rule.show === "function") data = await rule.show(p);
    else {
      const columns = getTableColumns(rule.table);
      const picked = Object.fromEntries(rule.show.map((key) => [key, columns[key]!]));
      const query = db.select(picked).from(rule.table).where(where);
      data = await (columns.createdAt ? query.orderBy(asc(columns.createdAt)) : query);
    }
    if (!data || (Array.isArray(data) && data.length === 0)) continue;
    sections.push({ key: rule.section ?? camel(getTableConfig(rule.table).name), label: rule.label, data });
  }
  return sections;
}
const camel = (name: string) => name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());
