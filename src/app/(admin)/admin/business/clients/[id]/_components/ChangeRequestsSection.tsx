import Link from "next/link";

import { fieldClass } from "@/components/forms/Fields";
import type { clientChangeRequests } from "@/lib/db/schema";
import { requestedTemplateId } from "@/lib/domain/client-changes";

/**
 * Wijzigingsverzoeken — portal-submitted change requests with approve/reject. The
 * `approveClientChange` / `rejectClientChange` server actions stay in clients/[id]/page.tsx
 * (they close over `id`). Company data is applied on approval; a recurring shift is not,
 * so the card says so before the office decides.
 */
type ChangeRequest = typeof clientChangeRequests.$inferSelect;

export function ChangeRequestsSection({
  pendingChanges,
  decidedChanges,
  approveClientChange,
  rejectClientChange,
  clientChangeFieldLabel,
}: {
  pendingChanges: ChangeRequest[];
  decidedChanges: ChangeRequest[];
  approveClientChange: (formData: FormData) => Promise<void>;
  rejectClientChange: (formData: FormData) => Promise<void>;
  clientChangeFieldLabel: (field: string) => string;
}) {
  return (
    <section className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
      <h2 className="font-serif text-lg text-ink-900">Wijzigingsverzoeken</h2>
      <p className="mt-1 text-sm text-ink-700">
        Wat de klant via het portaal heeft aangevraagd. Bij bedrijfs- en
        facturatiegegevens voert goedkeuren de wijziging direct door. Bij een
        vaste dienst verandert er niets vanzelf.
      </p>

      {pendingChanges.length === 0 ? (
        <p className="mt-4 rounded bg-bg-gray px-3 py-2 text-xs text-ink-500">
          Geen openstaande verzoeken.
        </p>
      ) : (
        <ul className="mt-4 space-y-4">
          {pendingChanges.map((r) => (
            <li
              key={r.id}
              className="rounded-lg border border-amber-300 bg-amber-50/50 p-4"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
                  {clientChangeFieldLabel(r.field)}
                </p>
                <span className="rounded-full bg-amber-100 px-2 py-0.5 font-ui text-[9px] uppercase tracking-wider text-amber-800">
                  Wacht op akkoord
                </span>
              </div>
              <div className="mt-2 grid gap-1 text-sm text-ink-900">
                {requestedTemplateId(r.field) ? (
                  <PatternByHand templateId={requestedTemplateId(r.field)!} />
                ) : (
                  <>
                    <p>
                      <span className="text-ink-500">Huidig:</span>{" "}
                      {formatChangeValue(r.currentValue)}
                    </p>
                    <p>
                      <span className="text-ink-500">Voorgesteld:</span>{" "}
                      <strong>{formatChangeValue(r.proposedValue)}</strong>
                    </p>
                  </>
                )}
                {r.reason ? (
                  <p className="text-xs text-ink-500">
                    Toelichting klant: {r.reason}
                  </p>
                ) : null}
              </div>

              <form action={approveClientChange} className="mt-3">
                <input type="hidden" name="requestId" value={r.id} />
                <textarea
                  name="decisionNotes"
                  rows={2}
                  placeholder="Optionele toelichting (gedeeld met de klant)"
                  className={`${fieldClass} placeholder-ink-500`}
                />
                <div className="mt-2 flex gap-2">
                  <button
                    type="submit"
                    className="rounded-full bg-emerald-600 px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-emerald-700"
                  >
                    {requestedTemplateId(r.field) ? "Akkoord geven" : "Goedkeuren"}
                  </button>
                  <button
                    type="submit"
                    formAction={rejectClientChange}
                    className="rounded-full border border-red-300 bg-white px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-red-700 hover:bg-red-50"
                  >
                    Afwijzen
                  </button>
                </div>
              </form>
            </li>
          ))}
        </ul>
      )}

      {decidedChanges.length > 0 ? (
        <details className="mt-5">
          <summary className="cursor-pointer font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500 hover:text-burgundy">
            Geschiedenis ({decidedChanges.length})
          </summary>
          <ul className="mt-3 space-y-2 text-sm">
            {decidedChanges.map((r) => (
              <li
                key={r.id}
                className="flex items-baseline justify-between gap-3 border-b border-ink-200 pb-2"
              >
                <span className="text-ink-900">
                  {clientChangeFieldLabel(r.field)}
                  {requestedTemplateId(r.field) ? "" : ` → ${formatChangeValue(r.proposedValue)}`}
                </span>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 font-ui text-[9px] uppercase tracking-wider ${
                    r.status === "approved"
                      ? "bg-emerald-100 text-emerald-700"
                      : "bg-bg-gray text-ink-500"
                  }`}
                >
                  {r.status !== "approved"
                    ? "Afgewezen"
                    : requestedTemplateId(r.field)
                      ? "Akkoord gegeven"
                      : "Doorgevoerd"}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

/** A pattern cannot be edited, so approving is only an answer to the klant. */
function PatternByHand({ templateId }: { templateId: string }) {
  return (
    <p className="rounded bg-white px-3 py-2 text-xs text-ink-700">
      Akkoord geven verandert niets aan de vaste dienst. De klant leest: “Akkoord, wij
      passen het aan.” Dat doe je daarna zelf. Pauzeer het patroon, annuleer de diensten die
      al klaarstaan en niet meer kloppen, en maak een nieuw patroon. Gaat het om losse
      datums? Zet die bij het patroon als uitzondering en annuleer de diensten op die datums.{" "}
      <Link
        href={`/admin/business/templates/${templateId}`}
        className="text-burgundy underline-offset-4 hover:underline"
      >
        Open het patroon
      </Link>
    </p>
  );
}

function formatChangeValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}
