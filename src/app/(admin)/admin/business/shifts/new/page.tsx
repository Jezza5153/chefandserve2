import { asc, isNull } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";

import { SHIFT_ANSWERS } from "../../answers";
import { withNews } from "../[id]/shift-page-answers";
import { readShiftForm } from "../_components/read-shift-form";
import { Field, ShiftFields } from "../_components/ShiftFields";
import { readTypedContact, sameContact } from "../_components/typed-contact";
import { ClientChoice } from "./ClientChoice";
import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { db } from "@/lib/db/client";
import { clients } from "@/lib/db/schema";
import { isImpersonating } from "@/lib/domain/impersonation";
import { requestForShift, type RequestForShift } from "@/lib/domain/request-to-shift";
import { clientDefaults, type Contact } from "@/lib/domain/shift-defaults";
import { createShift as createShiftDomain } from "@/lib/domain/shifts";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { answerUrl } from "@/lib/portal-answers";
import { typedFields } from "@/lib/typed-fields";

export const metadata = { title: "Nieuwe shift" };

/** Comes back here with the new client chosen. */
const NEW_CLIENT = "/admin/business/clients/new?terug=dienst";
const NOBODY: Contact = { name: null, phone: null };
/** A browser sends its own line ends. */
const asSent = (text: string | null | undefined) => text?.replace(/\r\n?/g, "\n") ?? null;

export default async function NewShiftPage({
  searchParams,
}: {
  /** `aanvraag`: the request of a client this shift is for. */
  searchParams: Promise<{ clientId?: string; aanvraag?: string }>;
}) {
  const session = await requirePermission("shifts", "write");
  const mayAddClient = await hasPermission(session, "clients", "write");
  const params = await searchParams;
  const requested = params.aanvraag
    ? (await hasPermission(session, "inbox", "triage"))
      ? await requestForShift(params.aanvraag)
      : { ok: false as const, error: "Je hebt geen rechten om aanvragen te behandelen. Vraag een collega." }
    : null;
  if (requested && !requested.ok) return <NoForm {...requested} />;

  const clientList = await db
    .select({
      id: clients.id,
      companyName: clients.companyName,
    })
    .from(clients)
    .where(isNull(clients.deletedAt))
    .orderBy(asc(clients.companyName));

  const requestId = requested?.id ?? null;
  const chosen = clientList.find((c) => c.id === (requested?.clientId ?? params.clientId)) ?? null;
  const usual = chosen ? await clientDefaults(chosen.id) : null;
  // What stands in the form when it opens: what the client asked goes before what is usual there.
  const shown = {
    clientId: chosen?.id ?? "",
    fields: { ...(usual && { location: usual.location, city: usual.city, dressCode: usual.dressCode }), ...requested?.fields },
    contact: requested?.contact ?? usual?.contact ?? NOBODY,
  };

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
    const contact = readTypedContact(typed, shown.contact);
    const read = readShiftForm(typed);
    if (!read.ok) return read.error;

    const fields = { ...read.fields };
    let onsiteContact = contact;
    if (shown.clientId && shown.clientId !== clientId) {
      // Another client was picked afterwards: what stood there of the first one was not typed.
      const { location, city, dressCode } = shown.fields;
      if (fields.location === location && fields.city === city) fields.location = fields.city = null;
      if (asSent(fields.dressCode) === asSent(dressCode)) fields.dressCode = null;
      if (sameContact(contact, shown.contact)) onsiteContact = NOBODY;
    } else if (usual?.location && fields.location === usual.location && shown.fields.city && fields.city !== shown.fields.city) {
      // The street that stood there is in the town that stood there.
      fields.location = null;
    }
    const result = await createShiftDomain({
      clientId,
      ...fields,
      onsiteContact,
      fromSubmissionId: requestId,
      createdBy: session.user.id,
    });
    if (!result.ok) {
      // This page then leads to the shift that was made of the request before.
      if (result.shiftId) redirect(`/admin/business/shifts/new?aanvraag=${requestId}`);
      return result.error;
    }
    redirect(withNews(answerUrl(`/admin/business/shifts/${result.shiftId}`, SHIFT_ANSWERS, "created"), result.news));
  }

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <Link
          href="/admin/business/shifts"
          className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
        >
          ← Shifts
        </Link>
      </div>

      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Nieuwe shift
      </p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">
        Plan een shift
      </h1>
      <p className="mt-3 text-sm text-ink-700">
        {requested
          ? "Kijk na wat er is ingevuld en sla de dienst op. De aanvraag is dan verwerkt en de klant krijgt een melding in het portaal."
          : "Vul de gegevens van de dienst in. Na het opslaan kun je op de pagina van de dienst chefs voorstellen."}
      </p>

      {requested ? <WhatTheClientAsked request={requested} /> : null}

      {clientList.length === 0 && (
        <div className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          Er zijn nog geen klanten.{" "}
          {mayAddClient ? (
            <Link href={NEW_CLIENT} className="underline">
              Voeg een klant toe
            </Link>
          ) : (
            "Vraag een collega die klanten mag toevoegen"
          )}
          .
        </div>
      )}

      <AnswerForm
        action={createShift}
        className="mt-8 grid gap-4 rounded-lg border border-ink-200 bg-white p-6 md:grid-cols-2"
      >
        <div className="md:col-span-2">
          {requested ? (
            <>
              <input type="hidden" name="clientId" value={shown.clientId} />
              <p className="text-sm text-ink-900">
                Klant: <strong>{chosen?.companyName}</strong>
              </p>
            </>
          ) : (
            <Field
              label="Klant"
              hint="Het adres, de contactpersoon en de kledingeis komen van de klant. Per dienst kun je ze hieronder aanpassen."
            >
              <ClientChoice clients={clientList} chosen={shown.clientId} />
            </Field>
          )}
          {mayAddClient && !requested ? (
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
          shift={shown.fields}
          contact={shown.contact}
          ratesHint="Laat je een tarief leeg, dan vullen we het standaardtarief van deze rol in, als dat er is."
        />
        <div className="md:col-span-2 flex justify-end">
          <SubmitButton className={btnClass}>Shift opslaan</SubmitButton>
        </div>
      </AnswerForm>
    </div>
  );
}

/** The words of the client next to the form, and what they did not know. */
function WhatTheClientAsked({ request }: { request: RequestForShift }) {
  return (
    <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5 text-sm text-ink-900">
      <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Wat de klant vroeg</h2>
      <dl className="mt-3 grid gap-x-4 gap-y-2 md:grid-cols-2">
        {request.words.map(({ label, value }) => (
          <div key={label}>
            <dt className="text-xs text-ink-500">{label}</dt>
            <dd className="whitespace-pre-line">{value}</dd>
          </div>
        ))}
      </dl>
      {request.unknown.length > 0 ? (
        <p className="mt-4 rounded border border-amber-300 bg-amber-50 px-3 py-2">
          Nog niet bekend: {request.unknown.join(", ")}. Vraag het de klant voordat je de dienst opslaat.
        </p>
      ) : null}
      <Link
        href={`/admin/business/inbox/client/${request.id}`}
        className="mt-3 inline-block text-burgundy underline-offset-4 hover:underline"
      >
        Bekijk de aanvraag
      </Link>
    </section>
  );
}

/** No shift can be made of this request: why, and where to go. */
function NoForm({ error, shiftId }: { error: string; shiftId?: string }) {
  const [href, label] = shiftId
    ? [`/admin/business/shifts/${shiftId}`, "Open de dienst"]
    : ["/admin/business/inbox", "Naar de inbox"];
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="font-serif text-3xl text-ink-900 md:text-4xl">Plan een shift</h1>
      <p role="alert" className="mt-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-ink-900">
        {error}{" "}
        <Link href={href} className="font-medium text-burgundy underline underline-offset-2">
          {label}
        </Link>
      </p>
    </div>
  );
}
