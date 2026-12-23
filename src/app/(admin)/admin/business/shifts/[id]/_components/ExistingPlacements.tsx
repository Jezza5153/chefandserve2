import Link from "next/link";

import { ChefCard } from "@/components/ChefCard";
import { fieldClass } from "@/components/forms/Fields";
import type { ChefCardData } from "@/lib/domain/chef-cards";
import { listVisibleComments } from "@/lib/domain/comments";
import { formatChefRole, formatPlacementStatus } from "@/lib/labels";
import type { Chef, Placement } from "@/lib/db/schema";

import { SubmitOnce } from "./SubmitOnce";

type PlacementComment = Awaited<ReturnType<typeof listVisibleComments>>[number];

/**
 * "Voorgestelde chefs" — existing placements list with status actions + a
 * per-placement comment thread. Action-bearing: the `setPlacementStatus` and
 * `replyComment` "use server" actions stay in page.tsx; this component receives
 * them as props (same names → moved JSX stays character-identical). The
 * `{existingPlacements.length > 0 && (...)}` guard stays in the page.
 */
export function ExistingPlacements({
  existingPlacements,
  commentsByPlacement,
  setPlacementStatus,
  propose,
  replyComment,
  completePlacementAction,
  chefValtUit,
  cards,
  checkOf,
}: {
  existingPlacements: { placement: Placement; chef: Chef }[];
  commentsByPlacement: Map<string, PlacementComment[]>;
  setPlacementStatus: (formData: FormData) => Promise<void>;
  propose: (formData: FormData) => Promise<void>;
  replyComment: (formData: FormData) => Promise<void>;
  completePlacementAction: (formData: FormData) => Promise<void>;
  chefValtUit: (formData: FormData) => Promise<void>;
  cards: Map<string, ChefCardData>;
  /** What stands in the way of the next step (it takes a reason, or is `final`), and what to know. */
  checkOf: (chefId: string) => Check;
}) {
  const nextStep = (p: Placement): NextStep | null =>
    p.status === "proposed"
      ? { to: "accepted", cta: "Accepteren", ...checkOf(p.chefId) }
      : p.status === "accepted"
        ? { to: "confirmed", cta: "Bevestigen", ...checkOf(p.chefId) }
        : null;
  const now = new Date();
  // The chef can no longer accept this offer. Without a new one it stays stuck here.
  const expired = (p: Placement) =>
    p.status === "proposed" && p.expiresAt !== null && p.expiresAt <= now;
  return (
    <section className="mt-10">
      <h2 className="font-serif text-xl text-ink-900">
        Voorgestelde chefs ({existingPlacements.length})
      </h2>
      <ul className="mt-4 space-y-2">
        {existingPlacements.map(({ placement, chef }) => (
          <li
            key={placement.id}
            className="rounded-lg border border-ink-200 bg-white p-4"
          >
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0 flex-1">
                {cards.get(chef.id) ? (
                  <ChefCard data={cards.get(chef.id)!}>
                    <span className="font-serif text-base text-ink-900 hover:text-burgundy hover:underline">
                      {chef.fullName}
                    </span>
                  </ChefCard>
                ) : (
                  <Link
                    href={`/admin/business/chefs/${chef.id}`}
                    className="font-serif text-base text-ink-900 hover:text-burgundy hover:underline"
                  >
                    {chef.fullName}
                  </Link>
                )}
                <p className="mt-0.5 text-xs text-ink-500">
                  {formatChefRole(chef.vakniveau)} · {chef.city ?? "—"}
                  {placement.matchScore && ` · match-score: ${placement.matchScore}`}
                </p>
                {expired(placement) ? (
                  <p className="mt-0.5 text-xs text-red-700">
                    De reactietijd is voorbij: de chef kan dit aanbod niet meer aannemen.
                  </p>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <PlacementStatusBadge status={placement.status} />
                {expired(placement) && (
                  <form action={propose}>
                    <input type="hidden" name="chefId" value={chef.id} />
                    <button
                      type="submit"
                      className="rounded-full border border-emerald-300 px-3 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-emerald-700 hover:bg-emerald-50"
                    >
                      Opnieuw voorstellen
                    </button>
                  </form>
                )}
                {placement.status === "proposed" && (
                  <>
                    {nextStep(placement)?.blockers.length ? null : (
                      <PlacementAction
                        action={setPlacementStatus}
                        placementId={placement.id}
                        newStatus="accepted"
                        label="✓ Accepteer"
                        tone="green"
                      />
                    )}
                    <PlacementAction
                      action={setPlacementStatus}
                      placementId={placement.id}
                      newStatus="rejected"
                      label="✗ Wijs af"
                      tone="red"
                    />
                  </>
                )}
                {placement.status === "accepted" && !nextStep(placement)?.blockers.length && (
                  <PlacementAction
                    action={setPlacementStatus}
                    placementId={placement.id}
                    newStatus="confirmed"
                    label="Bevestig"
                    tone="green"
                  />
                )}
                {placement.status === "confirmed" && (
                  <CompletePlacementButton
                    action={completePlacementAction}
                    placementId={placement.id}
                  />
                )}
                {/* DASH-PANIC: the 09:40 sick call. Reason is required — it decides
                    whether the chef's reliability score takes the hit (ziek/no-show)
                    or not (anders: klant verzette, onze fout). Submitting lands in the
                    dashboard fill drawer, or here when somebody still has to be called. */}
                {["accepted", "confirmed"].includes(placement.status) && (
                  <details className="relative">
                    <summary className="cursor-pointer list-none rounded-full border border-red-200 bg-white px-3 py-1.5 font-ui text-[11px] font-medium text-red-700 hover:bg-red-50">
                      Chef valt uit
                    </summary>
                    <form
                      action={chefValtUit}
                      className="absolute right-0 z-10 mt-2 w-72 rounded-lg border border-ink-200 bg-white p-3 shadow-lg"
                    >
                      <input type="hidden" name="placementId" value={placement.id} />
                      <label className="block font-ui text-[10px] uppercase tracking-[0.15em] text-ink-500">
                        Waarom valt {chef.fullName.split(" ")[0]} uit?
                      </label>
                      <select name="reason" required defaultValue="ziek" className={`${fieldClass} mt-1`}>
                        <option value="ziek">Ziek gemeld</option>
                        <option value="no_show">Niet komen opdagen</option>
                        <option value="anders">Anders (telt niet mee tegen de chef)</option>
                      </select>
                      <input
                        name="note"
                        maxLength={300}
                        placeholder="Notitie (optioneel)"
                        className={`${fieldClass} mt-2 placeholder-ink-500`}
                      />
                      <SubmitOnce className="mt-2 w-full rounded bg-red-700 px-3 py-2 font-ui text-[11px] font-semibold uppercase tracking-[0.12em] text-white hover:bg-red-800">
                        Bevestig uitval → zoek vervanging
                      </SubmitOnce>
                    </form>
                  </details>
                )}
              </div>
            </div>

            {["proposed", "accepted", "confirmed"].includes(placement.status) && (
              <LetOp warnings={checkOf(chef.id).warnings} />
            )}
            {nextStep(placement)?.final ? (
              <NotPossible step={nextStep(placement)!.cta} blockers={nextStep(placement)!.blockers} />
            ) : nextStep(placement)?.blockers.length ? (
              <OnlyWithReason
                action={setPlacementStatus}
                placementId={placement.id}
                step={nextStep(placement)!}
              />
            ) : null}

            {/* PR-KLANT-3: comment thread (all visibilities) + reply */}
            <div className="mt-3 border-t border-ink-100 pt-3">
              <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
                Berichten
              </p>
              {(commentsByPlacement.get(placement.id) ?? []).length > 0 ? (
                <ul className="mt-2 space-y-1.5">
                  {(commentsByPlacement.get(placement.id) ?? []).map((c) => (
                    <li key={c.id} className="text-sm">
                      <span className="text-ink-900">{c.body}</span>
                      <span className="ml-2 text-[11px] text-ink-500">
                        {c.authorKind === "client"
                          ? "Klant"
                          : c.authorKind === "chef"
                            ? "Chef"
                            : c.authorKind === "admin"
                              ? "Chef & Serve"
                              : "Systeem"}{" "}
                        · <CommentVisibilityTag visibility={c.visibility} />
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-xs text-ink-500">Nog geen berichten.</p>
              )}

              <form action={replyComment} className="mt-2">
                <input type="hidden" name="placementId" value={placement.id} />
                <textarea
                  name="body"
                  rows={2}
                  required
                  maxLength={1000}
                  placeholder="Reageer op de klant / chef…"
                  className={`${fieldClass} placeholder-ink-500`}
                />
                <div className="mt-2 flex items-center gap-2">
                  <select
                    name="visibility"
                    defaultValue="client_visible"
                    className="rounded border border-ink-200 bg-white px-2 py-1.5 text-xs text-ink-900 focus:border-burgundy focus:outline-none"
                  >
                    <option value="client_visible">Zichtbaar voor klant</option>
                    <option value="chef_visible">Zichtbaar voor chef</option>
                    <option value="internal">Interne notitie</option>
                  </select>
                  <SubmitOnce className="rounded-full bg-burgundy px-4 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-white hover:bg-burgundy-900">
                    Plaats bericht
                  </SubmitOnce>
                </div>
              </form>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

type Check = { blockers: string[]; warnings: string[]; final: boolean };
type NextStep = Check & { to: "accepted" | "confirmed"; cta: string };

/** What the office should know about this chef on this shift. It stops nothing. */
export function LetOp({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return null;
  return <p className="mt-2 text-xs text-amber-800">Let op: {warnings.join("; ")}</p>;
}

/** Something that no reason gets past. */
export function NotPossible({ step, blockers }: { step: string; blockers: string[] }) {
  return (
    <div className="mt-3 rounded-lg border border-red-300 bg-red-50/50 p-3 text-sm text-red-700">
      <p className="font-medium">{step} kan niet</p>
      <ul className="mt-1 list-disc pl-5">
        {blockers.map((b) => (
          <li key={b}>{b}</li>
        ))}
      </ul>
    </div>
  );
}

/** What stands in the way of the next step, and the form to go on anyway. */
function OnlyWithReason({
  action,
  placementId,
  step,
}: {
  action: (formData: FormData) => Promise<void>;
  placementId: string;
  step: NextStep;
}) {
  return (
    <div className="mt-3 rounded-lg border border-red-300 bg-red-50/50 p-3 text-sm text-red-700">
      <p className="font-medium">{step.cta} kan alleen met reden</p>
      <ul className="mt-1 list-disc pl-5">
        {step.blockers.map((b) => (
          <li key={b}>{b}</li>
        ))}
      </ul>
      <form action={action} className="mt-2 flex flex-wrap items-end gap-2">
        <input type="hidden" name="placementId" value={placementId} />
        <input type="hidden" name="newStatus" value={step.to} />
        <label className="block min-w-[220px] flex-1">
          <span className="mb-1 block text-xs">Reden (komt in het logboek)</span>
          <input name="overrideReason" required minLength={10} className={fieldClass} />
        </label>
        <button
          type="submit"
          className="rounded-full bg-red-700 px-3.5 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-white hover:bg-red-800"
        >
          Toch {step.cta.toLowerCase()}
        </button>
      </form>
    </div>
  );
}

function PlacementAction({
  action,
  placementId,
  newStatus,
  label,
  tone,
}: {
  action: (formData: FormData) => Promise<void>;
  placementId: string;
  newStatus: string;
  label: string;
  tone: "green" | "red";
}) {
  const c =
    tone === "green"
      ? "border-emerald-300 text-emerald-700 hover:bg-emerald-50"
      : "border-red-300 text-red-700 hover:bg-red-50";
  return (
    <form action={action}>
      <input type="hidden" name="placementId" value={placementId} />
      <input type="hidden" name="newStatus" value={newStatus} />
      <SubmitOnce className={`rounded-full border px-3 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.15em] ${c}`}>
        {label}
      </SubmitOnce>
    </form>
  );
}

function CompletePlacementButton({
  action,
  placementId,
}: {
  action: (formData: FormData) => Promise<void>;
  placementId: string;
}) {
  return (
    <form action={action}>
      <input type="hidden" name="placementId" value={placementId} />
      <button
        type="submit"
        className="rounded-full border border-emerald-300 bg-emerald-600 px-3 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-white hover:bg-emerald-700"
      >
        Markeer als afgerond
      </button>
    </form>
  );
}

function PlacementStatusBadge({ status }: { status: string }) {
  const tone =
    status === "confirmed"
      ? "bg-emerald-100 text-emerald-700"
      : status === "accepted"
        ? "bg-blue-100 text-blue-700"
        : status === "proposed"
          ? "bg-amber-100 text-amber-700"
          : status === "rejected" || status === "cancelled" || status === "no_show"
            ? "bg-red-100 text-red-700"
            : "bg-bg-gray text-ink-500";
  return (
    <span
      className={`rounded-full px-2.5 py-1 font-ui text-[9px] font-medium uppercase tracking-wider ${tone}`}
    >
      {formatPlacementStatus(status)}
    </span>
  );
}

function CommentVisibilityTag({ visibility }: { visibility: string }) {
  const label =
    visibility === "client_visible"
      ? "klant ziet dit"
      : visibility === "chef_visible"
        ? "chef ziet dit"
        : "intern";
  return (
    <span className="italic">{label}</span>
  );
}
