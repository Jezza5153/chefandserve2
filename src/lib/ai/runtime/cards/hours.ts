/** The cards about worked hours. */
import { loadHoursReminderTarget, hoursDetailForAi } from "@/lib/ai/read-model/hours";
import { clientMail, type Draft, FINAL, findShift, type Lines, mailTo, NoCard, noUndo } from "@/lib/ai/runtime/cards/find";
import type { ClientEmailEvent } from "@/lib/domain/client-recipients";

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

export const hoursCards = {
  "hours.approve": async (i: { hoursId: string }): Promise<Draft> => {
    const { detail, status, lines, amounts, chefMail, clientMail: toClient } = await findHours(i.hoursId);
    if (status !== "client_signed") throw new NoCard(detail.advies);
    return {
      title: "Uren goedkeuren",
      undo: noUndo("corrigeer de uren"),
      lines: [...lines, ...amounts],
      recipients: [...chefMail, ...(await toClient("hours_approved")), ...(await toClient("rating_pending"))],
      warning: [...detail.flags.map((flag) => `Let op: ${flag}.`), `${FINAL} De uren gaan mee met de volgende uitbetaling.`].join(" "),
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
    const { detail, status, lines, chefMail, clientMail: toClient } = await findHours(i.hoursId);
    const recipients = ["draft", "client_rejected", "admin_rejected"].includes(status)
      ? chefMail
      : status === "submitted"
        ? await toClient("hours_ready_to_sign")
        : [];
    if (recipients.length === 0) throw new NoCard(`Er is niemand om te herinneren: deze uren staan op "${detail.status}".`);
    return { title: "Herinnering over uren", undo: noUndo(), lines, recipients };
  },
};
