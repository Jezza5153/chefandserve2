"use server";

import type { ReactNode } from "react";

import { field } from "@/components/dashboard/fact-words";
import { readMessage } from "@/lib/ai/read-model/message-reader";
import { inboundAsText } from "@/lib/domain/inbound";
import { clientDefaults } from "@/lib/domain/shift-defaults";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";

import { mailFor } from "../berichten/mailboxes";
import { fromMessage } from "./new/from-message";
import { newShiftForm } from "./new/NewShiftForm";
import { clientsToChoose, NO_MAIL, NOBODY, whoAsks } from "./new/start";

export type ReadAnswer =
  | { ok: false; problem: string }
  /** The same form as on the page, filled in, for every shift in the message. */
  | { ok: true; said: string; forms: { day: string; form: ReactNode }[] };

/**
 * "Vul in": reads a pasted message, or the mail with this id, into the form for a new shift. Writes
 * nothing. What the person gets back they check and save with the button that is always there.
 */
export async function readIntoForm(data: FormData): Promise<ReadAnswer> {
  const session = await requirePermission("shifts", "write");
  const mailId = field(data, "mail");
  const mail = mailId ? await mailFor(session, mailId) : null;
  if (mailId && !mail) return { ok: false, problem: NO_MAIL };

  const reading = await readMessage({
    userId: session.user.id,
    text: mail ? inboundAsText(mail) : field(data, "message"),
    receivedAt: mail?.createdAt ?? null,
  });
  if (!reading.ok) return { ok: false, problem: reading.message };
  const { shifts, more, kind } = reading;
  if (shifts.length === 0) return { ok: false, problem: "In dit bericht staat geen dienst. Vul de velden zelf in." };

  const [clients, rights] = await Promise.all([clientsToChoose(), effectivePermissionKeys(session)]);
  const mayAddClient = rights.has("clients.write");
  const { client, note } = await whoAsks(reading, mail?.matchedClientId ?? null, clients, rights);
  const usual = client && (await clientDefaults(client.id));

  const total = shifts.length + more;
  const said = [
    total === 1 ? "Ingevuld." : `Dit bericht noemt ${total} diensten. Je slaat ze één voor één op; dit is de eerste.`,
    more > 0 && `Je ziet er hieronder ${shifts.length}. Plak het stuk met de rest apart.`,
    "Kijk alles na voordat je opslaat. Bij wat geel is, staat waarom.",
    kind === "wijziging" && "Let op: dit lijkt een wijziging van een dienst die er al is. Zoek die dan eerst op.",
    kind === "annulering" && "Let op: dit lijkt een annulering.",
  ];
  return {
    ok: true,
    said: said.filter(Boolean).join(" "),
    forms: shifts.map((shift, i) => {
      const read = fromMessage(shift, usual);
      return {
        day: read.day ?? `dienst ${i + 1}`,
        form: newShiftForm({
          clients,
          client,
          usual,
          said: read.said,
          fields: read.fields,
          contact: usual?.contact ?? NOBODY,
          notes: { ...read.notes, client: note },
          // With more shifts in it the mail is not done after the first one.
          mail: mail ? { id: mail.id, tick: mayAddClient && !mail.handledAt ? total === 1 : null } : undefined,
          mayAddClient,
        }),
      };
    }),
  };
}
