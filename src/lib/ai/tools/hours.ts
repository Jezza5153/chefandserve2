/**
 * Hours tools — read the approval queue, approve a row (first real financial action),
 * and remind the blocking party (first real outbound action). The mutating tools wrap
 * existing helpers so the AI's meta-audit row pairs with the domain's business row.
 */
import { z } from "zod";

import { hoursIdField } from "@/lib/ai/tools/fields";
import { defineTool } from "@/lib/ai/tools/registry";
import { approveHoursRow, rejectHoursRow } from "@/lib/domain/hours";
import { approvalRefusedText } from "@/lib/hours-labels";
import { hoursDetailForAi, listHoursAwaitingApproval } from "@/lib/ai/read-model/hours";
import { sendHoursReminder } from "@/lib/ai/actions/send-hours-reminder";

export const hoursListAwaitingApproval = defineTool({
  name: "hours.list_awaiting_approval",
  title: "Uren die op goedkeuring wachten",
  description:
    "De urenregels die de klant heeft getekend ('Door klant akkoord') en die nu op goedkeuring van kantoor wachten, met het hoursId. Gebruik de Nederlandse status uit het antwoord, nooit een technische code. Voor 'welke uren wachten nog op goedkeuring'. Niet voor uren die nog bij de klant liggen (clients.signoff_backlog) of de uren van één dienst (shifts.detail). Read-only.",
  risk: "read",
  permission: { resource: "hours", action: "read" },
  input: z.object({}),
  pages: "rows",
  run: async () => {
    const rows = await listHoursAwaitingApproval();
    const summary =
      rows.length === 0
        ? "Er wachten geen uren op goedkeuring."
        : `${rows.length} urenregel(s) wachten op je goedkeuring.`;
    return { data: { count: rows.length, rows }, summary };
  },
});

export const hoursDetail = defineTool({
  name: "hours.detail",
  title: "Urenregel in detail",
  description:
    "Eén urenregel volledig: chef, klant, dienst, gepland en werkelijk gewerkt, pauze, omzet, uurloon van de chef en tariefmarge, status en wanneer de klant tekende. Afwijkingen staan vooraan (begin of einde meer dan 30 minuten naast het rooster, een pauze langer dan een uur, notities van chef of klant, ontbrekend tarief), met een advies of je kunt goedkeuren. Voor 'klopt deze regel / kan ik deze uren goedkeuren'. Niet voor de lijst van wat er wacht (hours.list_awaiting_approval). Read-only.",
  risk: "read",
  permission: { resource: "hours", action: "read" },
  input: z.object({ hoursId: hoursIdField.describe("Id van de urenregel (uuid), uit hours.list_awaiting_approval of shifts.detail") }),
  run: async (input) => {
    const d = await hoursDetailForAi(input.hoursId);
    if (!d) throw new Error("deze urenregel bestaat niet (meer)");
    const summary =
      d.flags.length === 0
        ? `${d.chef} bij ${d.klant} — ${d.werkelijk}, tariefmarge ${d.tariefmarge}. ${d.advies}`
        : `⚠ ${d.flags.length} aandachtspunt(en) — ${d.flags.join("; ")}. ${d.advies}`;
    return { data: d, summary };
  },
});

export const hoursApprove = defineTool({
  name: "hours.approve",
  title: "Uren goedkeuren",
  description:
    "Keurt één urenregel definitief goed: van 'Door klant akkoord' naar 'Goedgekeurd voor uitbetaling'. De regel gaat mee in de volgende payroll-batch. Kijk eerst met hours.detail of er afwijkingen zijn. Niet voor een regel die de klant nog niet heeft getekend: herinner dan met hours.send_reminder. Bevestiging vereist.",
  risk: "financial",
  permission: { resource: "hours", action: "approve" },
  input: z.object({ hoursId: hoursIdField }),
  describeAction: (input) => `Urenregel ${input.hoursId} definitief goedkeuren (gaat mee in payroll).`,
  run: async (input, ctx) => {
    const res = await approveHoursRow({
      hoursId: input.hoursId,
      approverUserId: ctx.actor.requestedByUserId,
    });
    if (!res.ok) throw new Error(approvalRefusedText(res.reason));
    return { data: { id: input.hoursId }, summary: "Uren goedgekeurd." };
  },
});

export const hoursReject = defineTool({
  name: "hours.reject",
  title: "Uren afkeuren",
  description:
    "Zet één door de klant getekende urenregel terug naar de chef, met een reden. De chef past de uren aan en dient ze opnieuw in. De chef en de klant krijgen allebei een mail waar de reden letterlijk in staat. Niet als er alleen nog iemand moet indienen of tekenen (hours.send_reminder). Bevestiging vereist.",
  risk: "financial",
  permission: { resource: "hours", action: "approve" },
  input: z.object({
    hoursId: hoursIdField,
    reason: z.string().min(5, "geef een korte reden (min. 5 tekens)").describe("Wat er niet klopt. De chef en de klant lezen dit allebei"),
  }),
  describeAction: (input) => `Urenregel ${input.hoursId} afkeuren met reden: "${input.reason}".`,
  run: async (input, ctx) => {
    const res = await rejectHoursRow({
      hoursId: input.hoursId,
      rejecterUserId: ctx.actor.requestedByUserId,
      adminNotes: input.reason,
    });
    if (!res.ok) {
      throw new Error(
        res.reason === "reason-too-short"
          ? "Geef een reden (minimaal 5 tekens) waarom je terugzet."
          : approvalRefusedText("stale"),
      );
    }
    return { data: { id: input.hoursId }, summary: "Uren teruggezet naar de chef. De chef en de klant krijgen bericht, met de reden erbij." };
  },
});

export const hoursSendReminder = defineTool({
  name: "hours.send_reminder",
  title: "Herinnering sturen over uren",
  description:
    "Stuurt een herinnering over één urenregel naar wie aan zet is: de chef als hij nog moet indienen, de klant als die nog moet tekenen. Weigert als de regel op kantoor wacht of al klaar is. Voor 'herinner chef X aan zijn uren / vraag hotel Y om te tekenen'. Niet voor beschikbaarheid (chefs.send_availability_reminder) of een vrije tekst (email.send_to_chef, email.send_to_client). Bevestiging vereist.",
  risk: "outbound",
  permission: { resource: "reminders", action: "write" },
  input: z.object({ hoursId: hoursIdField.describe("Id van de urenregel (uuid), uit shifts.detail") }),
  describeAction: (input) => `Een herinnering sturen over urenregel ${input.hoursId} aan de partij die nog aan zet is.`,
  run: async (input) => {
    const res = await sendHoursReminder(input.hoursId);
    if (!res.ok) throw new Error(res.reason);
    // How many, not which addresses: those stand on the card, for the person.
    const to = res.recipients.length;
    return {
      data: { hoursId: input.hoursId, party: res.party, recipients: to },
      summary: `Herinnering gestuurd naar de ${res.party} (${to} ontvanger${to === 1 ? "" : "s"}).`,
    };
  },
});
