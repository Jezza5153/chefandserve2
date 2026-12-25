/** The cards about worked hours. */
import { loadHoursReminderTarget, hoursDetailForAi } from "@/lib/ai/read-model/hours";
import { asTheTool, clientMail, type Draft, FINAL, findShift, type Lines, mailTo, NoCard, NOTHING_SENT, noUndo } from "@/lib/ai/runtime/cards/find";
import { readCorrection, whyNotVoid, type CorrectionInput } from "@/lib/ai/tools/acting/hours";
import { lastHoursReminder } from "@/lib/domain/chasing";
import type { ClientEmailEvent } from "@/lib/domain/client-recipients";
import { UNSIGNED } from "@/lib/domain/hours";
import { amountsWhenApproved, changedFor, correctionsAreTold, currentHours, previewCorrection } from "@/lib/domain/hours-corrections";
import { CORRECTION_REFUSED, paidSoFar, previewText, stillOpenForChef, whoHearsOf } from "@/lib/domain/hours-in-words";
import { formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { formatEuro, formatWorkedMinutes } from "@/lib/hours-labels";

const OPEN: readonly string[] = ["client_signed", ...UNSIGNED];

async function findHours(id: string) {
  const [detail, target] = await Promise.all([hoursDetailForAi(id), loadHoursReminderTarget(id)]);
  if (!detail || !target) throw new NoCard("Deze urenregel bestaat niet (meer).");
  const { lines: shiftLines, shift } = await findShift(target.shiftId);
  const day = formatDutchDay(shift.startsAt, { weekday: "short", day: "numeric", month: "short" });
  const lines: Lines = [["Chef", detail.chef], ...shiftLines, ["Gewerkt", detail.werkelijk]];
  // Before the approval: with the surcharge that it adds.
  const cents = OPEN.includes(target.status) ? await amountsWhenApproved((await currentHours(id))!) : null;
  const amounts: Lines = [
    ["Loonkosten", cents ? formatEuro(cents.chefCents) : detail.loonkosten],
    ["Omzet", cents ? formatEuro(cents.clientCents) : detail.omzet],
  ];
  const toClient = (event: ClientEmailEvent) => clientMail(target.clientId, target.clientCompanyName, event);
  const chefMail = mailTo(target.chefFullName, target.chefEmail);
  return {
    detail,
    status: target.status,
    cents: cents ?? { chefCents: 0, clientCents: 0 },
    day,
    who: { hoursId: id, chefId: target.chefId, clientId: target.clientId },
    lines,
    amounts,
    chefMail,
    clientMail: toClient,
    /** Of the approval. */
    hears: async () => [...chefMail, ...(await toClient("hours_approved")), ...(await toClient("rating_pending"))],
  };
}

async function approveCard(hoursId: string, unsignedReason?: string): Promise<Draft> {
  const { detail, status, lines, amounts, hears } = await findHours(hoursId);
  const unsigned = unsignedReason !== undefined && UNSIGNED.includes(status);
  if (status !== "client_signed" && !unsigned) throw new NoCard(detail.advies);
  return {
    title: "Uren goedkeuren",
    undo: noUndo("corrigeer de uren"),
    lines: [...lines, ...amounts],
    recipients: await hears(),
    warning: [
      unsigned && `De klant heeft deze uren niet getekend: ze staan op "${detail.status}".`,
      ...detail.flags.map((flag) => `Let op: ${flag}.`),
      `${FINAL} De uren gaan mee met de volgende uitbetaling.`,
    ]
      .filter(Boolean)
      .join(" "),
  };
}

export const hoursCards = {
  "hours.approve": (i: { hoursId: string }): Promise<Draft> => approveCard(i.hoursId),
  "hours.finalize": async ({ hoursIds, unsignedReason }: { hoursIds: string[]; unsignedReason?: string }): Promise<Draft> => {
    const ids = [...new Set(hoursIds)];
    if (unsignedReason && ids.length > 1) throw new NoCard("Zonder handtekening van de klant gaat het één regel tegelijk, met een eigen reden.");
    if (ids.length === 1) {
      const card = await approveCard(ids[0]!, unsignedReason);
      return { ...card, title: unsignedReason ? "Uren goedkeuren zonder handtekening" : card.title, ...(unsignedReason && { text: unsignedReason.trim() }) };
    }
    const items = await Promise.all(
      ids.map(async (id) => {
        const { detail, status, cents, day, hears } = await findHours(id);
        const label = `${detail.chef} bij ${detail.klant}, ${day}: ${detail.werkelijk}, omzet ${formatEuro(cents.clientCents)}`;
        if (status !== "client_signed") return { label, leftOut: `staat op "${detail.status}"` };
        if (detail.flags.length > 0) return { label, leftOut: detail.flags.join("; ") };
        return { label, amountCents: cents.chefCents, recipients: await hears() };
      }),
    );
    return {
      title: "Uren goedkeuren",
      undo: noUndo("corrigeer de uren"),
      lines: [["Het totaal", "wat de chefs voor deze uren krijgen, met toeslag"]],
      warning: "De uren gaan mee met de volgende uitbetaling.",
      list: { field: "hoursIds", values: ids, items },
    };
  },
  "hours.correct": async (i: CorrectionInput): Promise<Draft> => {
    const [{ now, change, approved, minutes }, { status, lines, chefMail, clientMail: toClient }] = await Promise.all([asTheTool(() => readCorrection(i)), findHours(i.hoursId)]);
    const common = { title: "Uren corrigeren", undo: noUndo("corrigeer ze opnieuw"), text: i.reason.trim() };
    const who = lines.filter(([label]) => label !== "Gewerkt");
    const becomes = (rows: { label: string; was: string; becomes: string }[]): Lines =>
      rows.filter((row) => row.was !== row.becomes).map((row) => [row.label, `${row.was} wordt ${row.becomes}`]);

    if (approved) {
      const [worked, paid] = await Promise.all([previewCorrection({ hoursId: i.hoursId, ...change }), paidSoFar(i.hoursId)]);
      if (!worked.ok) throw new NoCard(CORRECTION_REFUSED[worked.reason]);
      const { before, after } = worked.preview;
      const { rows, notes } = previewText(worked.preview, paid!, await stillOpenForChef(paid!));
      const told = correctionsAreTold();
      return {
        ...common,
        lines: [...who, ...becomes(rows)],
        recipients: [
          ...(told && changedFor("chefCents", before, after) ? chefMail : []),
          ...(told && !paid!.creditedForGood && changedFor("clientCents", before, after) ? await toClient("hours_approved") : []),
        ],
        warning: [...notes, await whoHearsOf(i.hoursId, paid!.creditedForGood)].join(" "),
      };
    }
    const after = { ...now, ...change, workedMinutes: minutes };
    const [was, will] = await Promise.all([amountsWhenApproved(now), amountsWhenApproved(now, after)]);
    const signed = status === "client_signed";
    const time = (h: typeof after) => `${formatDutchTime(h.startedAt)} – ${formatDutchTime(h.endedAt)}`;
    return {
      ...common,
      lines: [
        ...who,
        ...becomes([
          { label: "Tijd", was: time(now), becomes: time(after) },
          { label: "Pauze", was: `${now.breakMinutes} min`, becomes: `${after.breakMinutes} min` },
          { label: "Gewerkt", was: formatWorkedMinutes(now.workedMinutes), becomes: formatWorkedMinutes(minutes) },
          { label: "Chef samen", was: formatEuro(was.chefCents), becomes: formatEuro(will.chefCents) },
          { label: "Klant samen", was: formatEuro(was.clientCents), becomes: formatEuro(will.clientCents) },
        ]),
      ],
      recipients: signed ? await toClient("hours_ready_to_sign") : [],
      warning: signed
        ? "De klant had al getekend en tekent opnieuw. Is de klant het al eens met de nieuwe tijden, doe het dan op het uurbriefje: daar kan de handtekening blijven staan."
        : `De uren zijn hiermee nog niet goedgekeurd. ${NOTHING_SENT}`,
    };
  },
  "hours.void": async ({ hoursId, reason }: { hoursId: string; reason: string }): Promise<Draft> => {
    const { detail, status, lines, amounts } = await findHours(hoursId);
    if (status === "void") throw new NoCard("Deze uren zijn al vervallen.");
    const inTheWay = await whyNotVoid(hoursId);
    if (inTheWay) throw new NoCard(inTheWay);
    return {
      title: "Uren laten vervallen",
      undo: noUndo(),
      lines: [...lines, ["Staat nu op", detail.status], ...amounts],
      text: reason.trim(),
      warning: `${FINAL} De uren tellen dan niet meer mee voor uitbetaling of factuur. ${NOTHING_SENT}`,
    };
  },
  "hours.reject": async (i: { hoursId: string; reason: string }): Promise<Draft> => {
    const { lines, amounts, chefMail, clientMail: toClient } = await findHours(i.hoursId);
    return {
      title: "Uren terugsturen",
      undo: noUndo(),
      lines: [...lines, ...amounts],
      recipients: [...chefMail, ...(await toClient("hours_admin_rejected"))],
      text: i.reason,
    };
  },
  "hours.send_reminder": async (i: { hoursId: string }): Promise<Draft> => {
    const { detail, status, who, lines, chefMail, clientMail: toClient } = await findHours(i.hoursId);
    const toChef = ["draft", "client_rejected", "admin_rejected"].includes(status);
    const recipients = toChef
      ? chefMail
      : status === "submitted"
        ? await toClient("hours_ready_to_sign")
        : [];
    if (!toChef && status !== "submitted") throw new NoCard(`Er is niemand om te herinneren: deze uren staan op "${detail.status}".`);
    if (recipients.length === 0) throw new NoCard(`Van ${toChef ? detail.chef : detail.klant} is geen e-mailadres bekend.`);
    const { last, refused } = await lastHoursReminder(who, toChef ? "chef" : "client");
    if (refused) throw new NoCard(refused);
    const before = last ? formatDutchDay(last, { weekday: "long", day: "numeric", month: "long" }) : "Nog niet eerder herinnerd";
    return { title: "Herinnering over uren", undo: noUndo(), lines: [...lines, ["Laatste herinnering", before]], recipients };
  },
};
