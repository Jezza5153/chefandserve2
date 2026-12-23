/** The cards about messages, applications, the agenda and what somebody keeps for himself. */
import { eq } from "drizzle-orm";

import { listOwnerMemory } from "@/lib/ai/read-model/owner-memory";
import { resolveAiActor } from "@/lib/ai/runtime/actor";
import {
  AFTER_READING,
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
import { showTime } from "@/lib/ai/tools/fields";
import { db } from "@/lib/db/client";
import { chefs, clients, users } from "@/lib/db/schema";
import { recipientsForClient } from "@/lib/domain/client-recipients";
import { convertProblem, loadSubmission, REFUSED, refusalText, submissionName } from "@/lib/domain/conversions";
import { listReminders } from "@/lib/domain/office-reminders";
import { amsterdamDayKey } from "@/lib/dutch-time";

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
  "intake.convert": async (i: { submissionId: string; kind: "chef" | "client" }, userId: string): Promise<Draft> => {
    const submission = await loadSubmission(i.kind, i.submissionId);
    if (!submission) throw new NoCard(REFUSED.gone);
    const { effectivePerms } = await resolveAiActor(userId);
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
  "agenda.remember": async (i: {
    title: string;
    date?: string;
    time?: string;
    notes?: string;
    linkedChefId?: string;
    linkedClientId?: string;
  }): Promise<Draft> => ({
    title: "Op de agenda zetten",
    undo: UNDO,
    lines: [
      ["Wat", i.title],
      ["Wanneer", showTime(`${i.date?.trim() || amsterdamDayKey(new Date())}T${i.time?.trim() || "09:00"}`)],
      ["Chef", i.linkedChefId && (await findChef(i.linkedChefId)).name],
      ["Klant", i.linkedClientId && (await findClient(i.linkedClientId)).name],
    ],
    text: i.notes,
    warning: AFTER_READING,
  }),
  "reminders.create": (i: { body: string; dueAt?: string }): Draft => ({
    title: "Op je takenlijst zetten",
    undo: noUndo("vink het af op je takenlijst"),
    lines: [["Wanneer", i.dueAt && showTime(i.dueAt)]],
    text: i.body,
    warning: AFTER_READING,
  }),
  "reminders.complete": async (i: { id: string }, userId: string): Promise<Draft> => {
    const task = (await listReminders(userId)).find(({ id }) => id === i.id);
    if (!task) throw new NoCard("Die taak staat niet (meer) op je lijst.");
    return {
      title: "Afvinken op je takenlijst",
      undo: noUndo("zet het opnieuw op je takenlijst"),
      text: task.body,
      warning: AFTER_READING,
    };
  },
  "memory.remember": (i: { text: string }): Draft => ({
    title: "Onthouden",
    undo: noUndo("laat het mij vergeten"),
    text: i.text,
    warning: AFTER_READING,
  }),
  "memory.forget": async (i: { id: string }, userId: string): Promise<Draft> => {
    const fact = (await listOwnerMemory(userId)).find(({ id }) => id === i.id);
    if (!fact) throw new NoCard("Dat stond niet (meer) bij wat ik voor je onthoud.");
    return {
      title: "Niet meer onthouden",
      undo: noUndo("laat het mij opnieuw onthouden"),
      text: fact.text,
      warning: AFTER_READING,
    };
  },
};
