/**
 * /client/request — a client asks for people. It lands in the inbox of the office, see
 * `src/lib/domain/portal-request.ts`.
 *
 * Who asks is looked up from the login: the form holds no client id.
 */
import { randomUUID } from "node:crypto";

import Link from "next/link";
import { redirect } from "next/navigation";

import { RequestForm } from "./RequestForm";
import { CallOffice } from "@/components/CallOffice";
import { btnClass, btnSecondaryClass } from "@/components/forms/Fields";
import {
  askedFields,
  createPortalRequest,
  emptyRequest,
  lastRequest,
  REQUEST_ROLES,
  requestingClient,
} from "@/lib/domain/portal-request";
import { amsterdamDayKey } from "@/lib/dutch-time";
import { requireAuth } from "@/lib/permissions";

export const metadata = { title: "Nieuwe aanvraag" };
export const dynamic = "force-dynamic";

const linkClass = "inline-flex min-h-11 items-center";

async function requireClientSelf() {
  const session = await requireAuth("/client/request");
  const client = await requestingClient(session.user.id);
  if (!client) redirect("/client");
  return { client, userId: session.user.id };
}

async function submitPortalRequest(_answer: string | null, form: FormData): Promise<string | null> {
  "use server";
  const made = await createPortalRequest({ ...(await requireClientSelf()), form });
  if (!made.ok) return made.error;
  redirect(`/client/request?ok=${made.days}`);
}

export default async function ClientRequestPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; zelfde?: string }>;
}) {
  const { client } = await requireClientSelf();
  const params = await searchParams;

  const sent = Math.floor(Number(params.ok) || 0);
  if (sent >= 1) {
    return (
      <div className="max-w-2xl">
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-6 md:p-10">
          <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-emerald-800">
            <span aria-hidden="true">✓ </span>Aanvraag ontvangen
          </p>
          <h1 className="mt-2 break-words font-serif text-2xl text-ink-900 md:text-4xl">
            Bedankt — we hebben je {sent > 1 ? `${sent} aanvragen` : "aanvraag"} binnen
          </h1>
          <p className="mt-4 max-w-prose break-words text-sm leading-relaxed text-ink-700">
            Maarten of Gina bekijkt je aanvraag en neemt contact met je op. Spoed? <CallOffice />
          </p>
          <p className="mt-3 text-sm text-ink-700">
            Je vindt {sent > 1 ? "ze" : "hem"} terug onder &ldquo;Mijn aanvragen&rdquo;, met wat er nu gebeurt.
          </p>
        </div>

        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/client/request" className={`${btnClass} ${linkClass}`}>
            Nog een aanvraag indienen
          </Link>
          <Link href="/client/requests" className={`${btnSecondaryClass} ${linkClass}`}>
            Mijn aanvragen
          </Link>
        </div>
      </div>
    );
  }

  const asks = askedFields();
  const last = asks.times ? await lastRequest(client) : null;
  const again = params.zelfde ? last : null;

  return (
    <div>
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Nieuwe aanvraag</p>
      <h1 className="mt-2 break-words font-serif text-2xl text-ink-900 md:text-4xl">Vraag personeel aan</h1>
      <p className="mt-4 max-w-prose break-words text-sm leading-relaxed text-ink-700">
        Vertel ons wat je nodig hebt. We zoeken wie erbij past en nemen contact met je op. Haast? <CallOffice />
      </p>

      {again ? (
        <p role="status" className="mt-6 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          Je vorige aanvraag staat ingevuld. Kijk hem na en kies een datum.
        </p>
      ) : last ? (
        <Link href="/client/request?zelfde=1" className={`mt-6 ${btnSecondaryClass} ${linkClass}`}>
          Zelfde als vorige keer
        </Link>
      ) : null}

      <RequestForm
        // Another start is another form.
        key={again ? "again" : "new"}
        action={submitPortalRequest}
        formId={randomUUID()}
        today={amsterdamDayKey(new Date())}
        roles={REQUEST_ROLES}
        segment={client.segment ?? ""}
        start={again ?? emptyRequest(client)}
        asks={asks}
      />

      <p className="mt-10 text-xs leading-relaxed text-ink-500">
        Door dit formulier in te dienen verzend je een aanvraag — er wordt geen contract automatisch gesloten. Maarten
        of Gina neemt contact op met een voorstel.
      </p>
    </div>
  );
}
