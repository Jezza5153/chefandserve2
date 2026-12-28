/** The cards about messages, applications, the agenda and what somebody keeps for himself. */
import { eq } from "drizzle-orm";

import { factDay, howLong, ruleInWords } from "@/lib/ai/read-model/facts-in-words";
import { resolveAiActor } from "@/lib/ai/runtime/actor";
import {
  AFTER_READING,
  asTheTool,
  type Draft,
  findChef,
  findClient,
  INVITE_LATER,
  mailTo,
  NoCard,
  NOTHING_SENT,
  noUndo,
  ownerCopy,
  UNDO,
} from "@/lib/ai/runtime/cards/find";
import { areaIsOn } from "@/lib/ai/tools/acting/area";
import { readAgendaUpdate } from "@/lib/ai/tools/acting/agenda-update";
import { readNewItem, type NewItem } from "@/lib/ai/tools/agenda";
import { showTime } from "@/lib/ai/tools/fields";
import { LINK_OFF } from "@/lib/ai/tools/intake";
import { db } from "@/lib/db/client";
import { chefs, clients, users } from "@/lib/db/schema";
import { agendaEventLabel, type AgendaEventKind } from "@/lib/domain/agenda-events";
import { recipientsForClient } from "@/lib/domain/client-recipients";
import { convertProblem, differences, loadSubmission, matchesFor, REFUSED, refusalText, submissionName } from "@/lib/domain/conversions";
import { listFacts, previewFact, RULE_TEXT, type By, type FactEffect, type FactInput } from "@/lib/domain/facts";
import { matchText } from "@/lib/domain/new-people";
import { listReminders } from "@/lib/domain/office-reminders";
import { formatDutchDateTime, formatDutchTime } from "@/lib/dutch-time";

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

const speaker = async (userId: string): Promise<By> => ({ userId, rights: (await resolveAiActor(userId)).effectivePerms, source: "chat" });
/** What the planning does with each of them. */
const COUNTS_FOR: Record<FactEffect, string> = {
  block: "voorstellen, bevestigen, automatisch vullen en open diensten",
  penalty: "het zoeken naar een chef: deze chef staat lager, met een waarschuwing",
  boost: "het zoeken naar een chef: deze chef staat hoger",
};

export const officeCards = {
  "email.send": async (i: Mail & { to: string }): Promise<Draft> => {
    const known = await ownerOfAddress(i.to);
    return {
      title: "Mail versturen",
      undo: noUndo(),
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
      undo: noUndo(),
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
      undo: noUndo(),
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
      undo: noUndo(),
      lines: [
        ["Hoe", CHANNEL[i.channel]],
        ["Uitkomst", CONTACT_OUTCOME[i.outcome ?? "note_only"]],
      ],
      text: i.note,
      warning: NOTHING_SENT,
      names: { targetName: name },
    };
  },
  "intake.convert": async (i: { submissionId: string; kind: "chef" | "client"; linkTo?: string }, userId: string): Promise<Draft> => {
    const submission = await loadSubmission(i.kind, i.submissionId);
    if (!submission) throw new NoCard(REFUSED.gone);
    const { effectivePerms } = await resolveAiActor(userId);
    if (i.linkTo) {
      if (!areaIsOn("clients")) throw new NoCard(LINK_OFF);
      const found = (await matchesFor(submission, effectivePerms)).find((match) => match.id === i.linkTo && match.record && match.name !== null);
      if (!found) throw new NoCard("Dit profiel lijkt niet op de aanmelding, of de aanmelding is al verwerkt. Er valt niets te koppelen.");
      const other = (await differences(submission, [found.id])).get(found.id) ?? [];
      return {
        title: `Aanmelding koppelen aan ${found.name}`,
        undo: noUndo(),
        lines: [
          ["Aanmelding van", submissionName(submission)],
          ["Hoort bij", `${matchText(i.kind, found)}, ${i.kind === "chef" ? "die chef hebben we al" : "die klant hebben we al"}`],
          ...other.map(({ label, form, here }): [string, string] => [`${label} in de aanmelding`, `${form} (profiel: ${here ?? "leeg"})`]),
        ],
        warning: `Er komt geen tweede profiel, en aan het profiel verandert niets. ${NOTHING_SENT}`,
      };
    }
    const problem = await convertProblem(submission, effectivePerms);
    if (problem) throw new NoCard(refusalText(i.kind, problem));
    return {
      title: i.kind === "chef" ? "Profiel voor een chef maken" : "Profiel voor een klant maken",
      undo: noUndo("pas het profiel aan"),
      lines: [
        ["Aanmelding van", submissionName(submission)],
        ["E-mailadres", submission.row.email],
        ["Telefoon", submission.row.phone],
      ],
      warning: INVITE_LATER,
    };
  },
  // From here on: these only wait for a yes after text by others was read.
  "agenda.remember": async (
    i: NewItem & { title: string; kind?: AgendaEventKind; notes?: string; checklist?: string[]; linkedChefId?: string; linkedClientId?: string },
  ): Promise<Draft> => {
    const { startsAt, endsAt, colleague } = await asTheTool(() => readNewItem(i));
    return {
      title: "Op de agenda zetten",
      undo: UNDO,
      lines: [
        ["Wat", i.title],
        ["Soort", i.kind && agendaEventLabel(i.kind)],
        ["Wanneer", `${formatDutchDateTime(startsAt)}${endsAt ? ` tot ${formatDutchTime(endsAt)}` : ""}`],
        ["Wie doet het", colleague?.name],
        ["Checklist", i.checklist?.join(", ")],
        ["Chef", i.linkedChefId && (await findChef(i.linkedChefId)).name],
        ["Klant", i.linkedClientId && (await findClient(i.linkedClientId)).name],
      ],
      text: i.notes,
      warning: AFTER_READING,
    };
  },
  "agenda.update": async (i: Parameters<typeof readAgendaUpdate>[0]): Promise<Draft> => {
    const { event, lines, becomes } = await asTheTool(() => readAgendaUpdate(i));
    return {
      title: "Agendapunt bijwerken",
      undo: UNDO,
      lines: [["Wat", event.title], ...(lines.length > 0 ? lines : [["Wordt", becomes] as [string, string]])],
      warning: AFTER_READING,
    };
  },
  "reminders.create": (i: { body: string; dueAt?: string }): Draft => ({
    title: "Op je takenlijst zetten",
    undo: UNDO,
    lines: [["Wanneer", i.dueAt && showTime(i.dueAt)]],
    text: i.body,
    warning: AFTER_READING,
  }),
  "reminders.complete": async (i: { id: string }, userId: string): Promise<Draft> => {
    const task = (await listReminders(userId)).find(({ id }) => id === i.id);
    if (!task) throw new NoCard("Die taak staat niet (meer) op je lijst.");
    return {
      title: "Afvinken op je takenlijst",
      undo: UNDO,
      text: task.body,
      warning: AFTER_READING,
    };
  },
  // With a rule always, and otherwise after text by others was read.
  "memory.remember": async (i: FactInput, userId: string): Promise<Draft> => {
    const seen = await previewFact(i, await speaker(userId));
    if (!seen.ok) throw new NoCard(seen.error);
    const { effect, statement, chefName, clientName, known, replaces, planned } = seen;
    const from = replaces && [replaces.saidBy, replaces.decidedAt && factDay(replaces.decidedAt)].filter(Boolean).join(", ");
    const lines: Draft["lines"] = [
      ["Chef", chefName],
      ["Klant", clientName],
      ["Geldt voor", effect ? COUNTS_FOR[effect] : seen.kind === "fact" ? "heel kantoor, om te lezen" : "alleen jouw vragen"],
      ["Tot en met", howLong(seen)],
      ["Staat er al", known ? "ja, de termijn begint opnieuw" : null],
      ["Vervangt", replaces && `"${replaces.statement}"${from && ` (${from})`}`],
      ["Staat nu nog gepland", planned.map((p) => p.line).join("; ")],
    ];
    return {
      title: effect ? `Vastleggen: ${ruleInWords(effect, chefName!, clientName!)}` : "Onthouden",
      undo: known ? noUndo() : UNDO,
      lines,
      text: effect && statement === RULE_TEXT[effect] ? undefined : statement,
      warning: effect ? `${NOTHING_SENT}${planned.length > 0 ? " Wat al gepland staat, blijft staan." : ""}` : AFTER_READING,
    };
  },
  "memory.forget": async (i: { id: string }, userId: string): Promise<Draft> => {
    const fact = (await listFacts({ withEnded: true }, await speaker(userId))).find(({ id }) => id === i.id);
    if (!fact) throw new NoCard("Dat staat niet (meer) bij wat onthouden is.");
    const { effect, chef, client, saidBy, decidedAt, statement } = fact;
    return {
      title: effect ? `Weghalen: ${ruleInWords(effect, chef!.name, client!.name)}` : "Niet meer onthouden",
      undo: UNDO,
      lines: [
        ["Chef", chef?.name],
        ["Klant", client?.name],
        ["Vastgelegd", [saidBy, decidedAt && factDay(decidedAt)].filter(Boolean).join(", ")],
      ],
      text: statement,
      warning: effect ? "De planning houdt hier dan geen rekening meer mee." : AFTER_READING,
    };
  },
};
