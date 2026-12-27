import Link from "next/link";
import { redirect } from "next/navigation";

import { mailboxesOf } from "../../berichten/mailboxes";
import { SHIFT_ANSWERS } from "../../answers";
import { withNews } from "../[id]/shift-page-answers";
import { readShiftForm } from "../_components/read-shift-form";
import { Field, ShiftFields, type FieldNote, type FieldNotes } from "../_components/ShiftFields";
import { readTypedContact, sameContact } from "../_components/typed-contact";
import { ClientChoice } from "./ClientChoice";
import { NOBODY, type ClientToChoose } from "./start";
import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass, Checkbox } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { setInboundHandled } from "@/lib/domain/inbound";
import { isImpersonating } from "@/lib/domain/impersonation";
import type { ShiftFields as Shift } from "@/lib/domain/shift-changes";
import type { ClientDefaults, Contact } from "@/lib/domain/shift-defaults";
import { createShift as createShiftDomain } from "@/lib/domain/shifts";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { answerUrl } from "@/lib/portal-answers";
import { typedFields } from "@/lib/typed-fields";

/** Comes back here with the new client chosen. */
export const NEW_CLIENT = "/admin/business/clients/new?terug=dienst";
/** A browser sends its own line ends. */
const asSent = (text: string | null | undefined) => text?.replace(/\r\n?/g, "\n") ?? null;

export type NewShiftStart = {
  clients: ClientToChoose[];
  client: ClientToChoose | null;
  /** What is usual at that client. */
  usual: ClientDefaults | null;
  /** What the request or the message says. */
  said?: Partial<Shift>;
  /** What stands in the form. */
  fields: Partial<Shift>;
  contact: Contact;
  /** The request of a client: saving settles it, and the client cannot be another one. */
  requestId?: string;
  /** The mail this shift comes from. `tick`: whether "afgehandeld" is on, or null when it cannot be ticked. */
  mail?: { id: string; tick: boolean | null };
  notes?: FieldNotes & { client?: FieldNote };
  mayAddClient: boolean;
};

/**
 * The form for a new shift with what is known in it. The page draws it, and so does the answer after
 * a message was read. Call it as a function: it holds the action that saves.
 */
export function newShiftForm({ clients, client, usual, said = {}, fields: shown, contact: shownContact, requestId, mail, notes = {}, mayAddClient }: NewShiftStart) {
  const clientShown = client?.id ?? "";
  const mailId = mail?.id;
  const usualStreet = usual?.location;

  async function createShift(_previous: string | null, formData: FormData): Promise<string | null> {
    "use server";
    const session = await requirePermission("shifts", "write");
    if (requestId) {
      await requirePermission("inbox", "triage");
      if (await isImpersonating()) {
        return "Er is niets opgeslagen: een aanvraag verwerken kan niet terwijl je met iemand meekijkt. Stop daar eerst mee.";
      }
    }
    const typed = typedFields(formData);
    const clientId = typed.required("clientId", "Klant");
    const contact = readTypedContact(typed, shownContact);
    const read = readShiftForm(typed);
    if (!read.ok) return read.error;

    const fields = { ...read.fields };
    let onsiteContact = contact;
    if (clientShown && clientShown !== clientId) {
      // Another client was picked afterwards: what stood there of the first one was not typed.
      if (!said.location && fields.location === (shown.location ?? null) && (said.city || fields.city === (shown.city ?? null))) {
        fields.location = null;
        if (!said.city) fields.city = null;
      }
      if (!said.dressCode && asSent(fields.dressCode) === asSent(shown.dressCode)) fields.dressCode = null;
      if (sameContact(contact, shownContact)) onsiteContact = NOBODY;
    } else if (usualStreet && fields.location === usualStreet && shown.city && fields.city !== shown.city) {
      // The street that stood there is in the town that stood there.
      fields.location = null;
    }
    const result = await createShiftDomain({
      clientId,
      ...fields,
      onsiteContact,
      fromSubmissionId: requestId ?? null,
      createdBy: session.user.id,
    });
    if (!result.ok) {
      // This page then leads to the shift that was made of the request before.
      if (result.shiftId) redirect(`/admin/business/shifts/new?aanvraag=${requestId}`);
      return result.error;
    }
    if (mailId && typed.text("mailHandled") === "on" && (await hasPermission(session, "clients", "write"))) {
      // The shift is there whatever happens here. A mail that stays open is seen on Berichten.
      await setInboundHandled({ id: mailId, handled: true, actorId: session.user.id, viewer: await mailboxesOf(session) }).catch((e) =>
        console.error("[new shift] the mail stays open:", e instanceof Error ? e.message : e),
      );
    }
    redirect(withNews(answerUrl(`/admin/business/shifts/${result.shiftId}`, SHIFT_ANSWERS, "created"), result.news));
  }

  return (
    <AnswerForm
      action={createShift}
      className="mt-8 grid gap-4 rounded-lg border border-ink-200 bg-white p-6 md:grid-cols-2"
    >
      <div className="md:col-span-2">
        {requestId ? (
          <>
            <input type="hidden" name="clientId" value={clientShown} />
            <p className="text-sm text-ink-900">
              Klant: <strong>{client?.companyName}</strong>
            </p>
          </>
        ) : (
          <Field
            label="Klant"
            hint="Het adres, de contactpersoon en de kledingeis komen van de klant. Per dienst kun je ze hieronder aanpassen."
            note={notes.client}
          >
            <ClientChoice clients={clients} chosen={clientShown} mailId={mailId} />
          </Field>
        )}
        {mayAddClient && !requestId ? (
          <p className="mt-1 text-xs text-ink-500">
            Staat de klant er niet bij?{" "}
            <Link href={NEW_CLIENT} className="text-burgundy underline-offset-4 hover:underline">
              Nieuwe klant
            </Link>
            . Doe dit eerst: wat je hieronder invult, blijft dan niet staan.
          </p>
        ) : null}
      </div>
      <ShiftFields
        shift={shown}
        contact={shownContact}
        notes={notes}
        ratesHint="Laat je een tarief leeg, dan vullen we het standaardtarief van deze rol in, als dat er is."
      />
      {mail && mail.tick !== null ? (
        <div className="md:col-span-2">
          <Checkbox name="mailHandled" label="Zet het bericht op afgehandeld" defaultChecked={mail.tick} />
        </div>
      ) : null}
      <div className="md:col-span-2 flex justify-end">
        <SubmitButton className={btnClass}>Shift opslaan</SubmitButton>
      </div>
    </AnswerForm>
  );
}
