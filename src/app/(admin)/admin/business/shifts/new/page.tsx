import Link from "next/link";

import { mailFor } from "../../berichten/mailboxes";
import { PasteMessage } from "../_components/PasteMessage";
import { readIntoForm } from "../_read-actions";
import { NEW_CLIENT, newShiftForm } from "./NewShiftForm";
import { clientsToChoose, NO_MAIL, NOBODY } from "./start";
import { readerOn } from "@/lib/ai/read-model/message-reader";
import { requestForShift, type RequestForShift } from "@/lib/domain/request-to-shift";
import { clientDefaults } from "@/lib/domain/shift-defaults";
import { formatDutchDateTime } from "@/lib/dutch-time";
import { hasPermission, requirePermission } from "@/lib/permissions";

export const metadata = { title: "Nieuwe shift" };

export default async function NewShiftPage({
  searchParams,
}: {
  /** `aanvraag`: the request of a client this shift is for. `bericht`: the mail it comes from. */
  searchParams: Promise<{ clientId?: string; aanvraag?: string; bericht?: string }>;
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
  const mail = !requested && params.bericht ? await mailFor(session, params.bericht) : null;
  if (!requested && params.bericht && !mail) return <NoForm error={NO_MAIL} />;

  const clientList = await clientsToChoose();
  const wanted = requested?.clientId ?? params.clientId ?? mail?.matchedClientId;
  const chosen = clientList.find((c) => c.id === wanted) ?? null;
  const usual = chosen ? await clientDefaults(chosen.id) : null;
  const form = newShiftForm({
    clients: clientList,
    client: chosen,
    usual,
    said: requested?.fields,
    // What the client asked goes before what is usual there.
    fields: { ...(usual && { location: usual.location, city: usual.city, dressCode: usual.dressCode }), ...requested?.fields },
    contact: requested?.contact ?? usual?.contact ?? NOBODY,
    requestId: requested?.id,
    mail: mail ? { id: mail.id, tick: mayAddClient && !mail.handledAt ? true : null } : undefined,
    mayAddClient,
  });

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

      {requested || !(mail || readerOn()) ? (
        form
      ) : (
        <PasteMessage
          read={readerOn() ? readIntoForm : undefined}
          mail={
            mail
              ? {
                  id: mail.id,
                  about: `${mail.subject || "(geen onderwerp)"}, van ${mail.fromName ?? mail.fromEmail} op ${formatDutchDateTime(mail.createdAt)}`,
                  text: mail.bodyPreview,
                }
              : undefined
          }
        >
          {form}
        </PasteMessage>
      )}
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
