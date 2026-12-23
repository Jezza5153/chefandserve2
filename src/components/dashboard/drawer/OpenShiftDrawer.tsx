import Link from "next/link";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clients, placements, shifts } from "@/lib/db/schema";
import { findMatchesForShift } from "@/lib/domain/matching";
import {
  summarizePendingProposals,
  noResponseThresholdMin,
} from "@/lib/domain/proposal-wait";
import { formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { shiftOpsStatus, type OpsTone } from "@/lib/shift-ops-status";
import { assertChefsDeployable, type DeployabilityGate } from "@/lib/domain/chef-deployability-gate";
import { estimateTravel, estimateMargin, eur, type MarginEstimate, type TransportMode } from "@/lib/domain/travel";
import { summarizeFillBlockers } from "@/lib/domain/fill-blockers";
import { env } from "@/lib/env";
import { assistantReady } from "@/lib/ai/read-model/assistant-ready";
import { formatShiftRole } from "@/lib/labels";
import { hasPermission, requireAuth } from "@/lib/permissions";
import { whatsAppLink } from "@/lib/phone";
import { OverrideDeployabilityBlock } from "@/components/OverrideDeployabilityBlock";
import { AiQuickAsk } from "@/components/ai/AiQuickAsk";
import { proposeFromDashboard, logChefContactFromDashboard } from "@/app/(admin)/admin/business/_actions";

/**
 * "Vul deze dienst" — the lean fill view for an open/critical/underfilled shift.
 * Signal → Context (who/when/how-short + blocker) → Action (Stel voor, reusing
 * proposePlacement) → Confirmation (the action redirects to ?done=). The full,
 * intel-rich match list (travel/pair-memory) stays on the shift-detail page, linked at
 * the bottom — this drawer is the quick one-click fill. P3c optionally surfaces per-
 * candidate tariefmarge here too (MATCHING_MARGIN_GUARD_ENABLED) so the financial signal is at
 * the fill moment.
 */
export async function OpenShiftDrawer({ shiftId }: { shiftId: string }) {
  const [shift] = await db
    .select({
      id: shifts.id,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      roleNeeded: shifts.roleNeeded,
      headcount: shifts.headcount,
      city: shifts.city,
      status: shifts.status,
      companyName: clients.companyName,
      // P3c margin guard inputs (only read when MATCHING_MARGIN_GUARD_ENABLED).
      clientRateCents: shifts.clientRateCents,
      chefRateCents: shifts.chefRateCents,
      latitude: shifts.latitude,
      longitude: shifts.longitude,
    })
    .from(shifts)
    .leftJoin(clients, eq(clients.id, shifts.clientId))
    .where(eq(shifts.id, shiftId))
    .limit(1);

  if (!shift) {
    return <p className="text-sm text-ink-700">Deze dienst bestaat niet (meer).</p>;
  }
  if (shift.status === "cancelled") {
    return <p className="rounded-lg bg-bg-gray px-3 py-4 text-sm text-ink-700">Deze dienst is geannuleerd. Er is geen chef meer nodig.</p>;
  }
  const session = await requireAuth();
  const mayPlan = await hasPermission(session, "shifts", "write");
  const mayOpenChef = await hasPermission(session, "chefs", "write");

  // One grouped count → confirmed / accepted / proposed separately, so the ops-status line
  // (below) can tell "wacht op reactie" from "chef gevonden" from "bemand". `filled` keeps
  // its old meaning (confirmed + accepted) for the headcount display + open-slot calc.
  const statusCounts = await db
    .select({ status: placements.status, n: sql<number>`count(*)::int` })
    .from(placements)
    .where(eq(placements.shiftId, shiftId))
    .groupBy(placements.status);
  const countBy = new Map(statusCounts.map((r) => [r.status, r.n]));
  // As filledPlaces in report-definitions.ts: confirmed, or already worked.
  const confirmedN = (countBy.get("confirmed") ?? 0) + (countBy.get("completed") ?? 0);
  const acceptedN = countBy.get("accepted") ?? 0;
  // Open slots are measured against these places only, so this line agrees with the
  // ops-status chip (which is confirmed-based). Accepted-but-unconfirmed is shown separately
  // below — counting it as "bemand" would overstate staffing (the slot isn't locked yet).
  const openConfirmed = Math.max(shift.headcount - confirmedN, 0);

  // P3 Track C operational status language — ONE legible state + "wat gebeurt er nu?".
  const ops = shiftOpsStatus({
    shiftStatus: shift.status,
    headcount: shift.headcount,
    confirmed: confirmedN,
    accepted: acceptedN,
    proposedPending: countBy.get("proposed") ?? 0,
    startsAt: shift.startsAt,
  });

  const hoursToStart = Math.round((new Date(shift.startsAt).getTime() - Date.now()) / 3_600_000);

  // P4d no-response timer: the proposals already in flight (status 'proposed', awaiting a
  // chef reply). These are EXCLUDED from `matches` below (matching skips already-placed
  // chefs), so without this the owner can't see what's pending and may re-propose the same
  // person. Read-only — surfaces live state + a stale/next-step nudge.
  const pendingRows = await db
    .select({ chefId: placements.chefId, chefName: chefs.fullName, proposedAt: placements.proposedAt, seenAt: placements.seenAt })
    .from(placements)
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .where(and(eq(placements.shiftId, shiftId), eq(placements.status, "proposed")))
    .orderBy(placements.proposedAt);
  const pending = summarizePendingProposals(pendingRows, {
    now: Date.now(),
    thresholdMin: noResponseThresholdMin(hoursToStart),
  });

  const matches = await findMatchesForShift(shiftId, { limit: 6 });
  // P3a: per-candidate deployability (flag-gated, one batched read). When off the Map is
  // empty → every chef renders the normal one-click propose, behaviour unchanged.
  const gateByChef: Map<string, DeployabilityGate> =
    env.COMPLIANCE_HARDGATE_ENABLED === "true"
      ? await assertChefsDeployable(matches.map((m) => m.chef.id))
      : new Map();
  const startTxt = startLabel(shift.startsAt, shift.endsAt);

  // P3c margin guard (flag-gated): per-candidate tariefmarge minus travel surfaced
  // at the choice moment, so the fill-drawer carries the financial signal the shift-detail
  // page already shows. Pure compute on already-loaded data (chef rate/lat/lng live on
  // m.chef) — no extra query. Off → empty Map → drawer unchanged + no compute.
  const marginByChef = new Map<string, MarginEstimate>();
  if (env.MATCHING_MARGIN_GUARD_ENABLED === "true") {
    const shiftCoords =
      shift.latitude && shift.longitude ? { lat: Number(shift.latitude), lng: Number(shift.longitude) } : null;
    const shiftHours = (new Date(shift.endsAt).getTime() - new Date(shift.startsAt).getTime()) / 3_600_000;
    for (const m of matches) {
      const c = m.chef;
      const travelCents =
        shiftCoords && c.latitude && c.longitude
          ? estimateTravel({
              from: { lat: Number(c.latitude), lng: Number(c.longitude) },
              to: shiftCoords,
              mode: (c.transportMode as TransportMode | null) ?? "none",
            }).costCents
          : 0;
      marginByChef.set(
        c.id,
        estimateMargin({
          clientRateCents: shift.clientRateCents,
          chefRateCents: c.hourlyRateMinCents ?? shift.chefRateCents,
          hours: shiftHours,
          travelCents,
        }),
      );
    }
  }

  // P3 blocker explanation: WHY is a shift WITH candidates still hard to fill? Aggregates
  // the gate signals the drawer already computed (P3a compliance · P3c margin) + the
  // matching travel/klant-block warnings. Rich when the matching flags are on; empty when
  // the candidates are simply fine (then the shift is just open, no blocker line).
  const fillBlockers = summarizeFillBlockers(
    matches.map((m) => ({
      complianceBlocked: gateByChef.get(m.chef.id)?.deployable === false,
      marginNegative: marginByChef.get(m.chef.id)?.tone === "negative",
      outOfRadius: m.warnings.some((w) => w.startsWith("Buiten reisafstand")),
      klantBlocked: m.warnings.includes("door klant geblokkeerd"),
    })),
  );

  return (
    <div className="space-y-4">
      {/* Header / context */}
      <div className="rounded-lg border border-ink-200 bg-white p-4">
        <p className="font-serif text-base text-ink-900">{shift.companyName ?? "Onbekende klant"}</p>
        <p className="mt-0.5 text-sm text-ink-700">
          {formatShiftRole(shift.roleNeeded)} · {startTxt}
          {shift.city ? ` · ${shift.city}` : ""}
        </p>
        {/* P3 Track C: one legible operational status + the quantitative fill line. */}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className={`rounded-full px-2.5 py-0.5 font-ui text-[10px] font-medium uppercase tracking-[0.12em] ${opsTone(ops.tone)}`}>
            {ops.label}
          </span>
          <span className="text-sm font-medium text-burgundy">
            {openConfirmed > 0 ? `Mist ${openConfirmed} chef${openConfirmed === 1 ? "" : "s"}` : "Bemand"} · {confirmedN}/{shift.headcount} bevestigd
            {acceptedN > 0 ? ` · ${acceptedN} geaccepteerd (nog te bevestigen)` : ""}
            {hoursToStart >= 0 ? ` · start over ${hoursToStart}u` : " · gestart"}
          </span>
        </div>
        <p className="mt-1 text-xs text-ink-500">Wat gebeurt er nu? {ops.nextStep}</p>
        {/* P5a: shift-context AI quick-asks → hand the prompt to the assistant (it answers
            via the confirm-gated tools: shortlist, belvolgorde, klantbericht). */}
        {(await assistantReady()) && (
          <AiQuickAsk
            items={[
              { label: "Wie kan dit?", prompt: aiCtx("Wie kan deze dienst doen", shift) + " Geef een korte shortlist met redenen en een aanrader." },
              { label: "Waarom moeilijk?", prompt: aiCtx("Waarom is deze dienst moeilijk te vullen", shift) },
              { label: "Maak belvolgorde", prompt: aiCtx("Maak een belvolgorde van chefs voor deze dienst", shift) },
              { label: "Bericht aan klant", prompt: aiCtx("Stel een kort, geruststellend bericht op aan de klant over deze dienst — we zijn ermee bezig", shift) },
            ]}
          />
        )}
      </div>

      {/* P4d no-response timer — who's already been proposed and is still awaiting a reply,
          how long they've waited, and (when stale) the next-step nudge. Keeps the owner from
          re-proposing someone whose offer is still open. */}
      {pending.proposals.length > 0 && (
        <div className="rounded-lg border border-ink-200 bg-bg-gray/40 p-3">
          <p className="font-ui text-[10px] font-medium uppercase tracking-[0.14em] text-ink-500">
            Al voorgesteld — wacht op reactie
          </p>
          <ul className="mt-1.5 space-y-1">
            {pending.proposals.map((p) => (
              <li key={p.chefId} className="flex items-center justify-between gap-2 text-sm">
                <span className="truncate text-ink-800">{p.chefName}</span>
                <span className={`shrink-0 font-ui text-[11px] ${p.stale ? "text-amber-700" : "text-ink-500"}`}>
                  {p.seen ? "gezien · " : ""}wacht {p.waitLabel}
                  {p.stale ? " · geen reactie" : ""}
                </span>
              </li>
            ))}
          </ul>
          {pending.nudge && (
            <p className="mt-2 rounded-md bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">⏱ {pending.nudge}</p>
          )}
        </div>
      )}

      {/* Blocker line (why not solved instantly) — zero matches, OR candidates exist but
          the gates flag why it's hard (compliance / klant-block / reisafstand / tariefmarge). */}
      {matches.length === 0 ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <span className="font-medium">Waarom nog niet opgelost?</span> Geen beschikbare match gevonden — verbreed de
          zoektocht, pas het tarief aan, of bekijk de volledige matchlijst.
        </div>
      ) : fillBlockers.length > 0 ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <span className="font-medium">Waarom moeilijk te vullen?</span>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {fillBlockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Action — ranked candidates with one-click Stel voor */}
      {matches.length > 0 && (
        <ul className="space-y-2">
          {matches.map((m) => (
            <li key={m.chef.id} className="rounded-lg border border-ink-200 bg-white p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {mayOpenChef ? (
                      <Link
                        href={`/admin/business/chefs/${m.chef.id}`}
                        className="font-serif text-sm text-ink-900 hover:text-burgundy hover:underline"
                      >
                        {m.chef.fullName}
                      </Link>
                    ) : (
                      <span className="font-serif text-sm text-ink-900">{m.chef.fullName}</span>
                    )}
                    <span className={`rounded-full px-2 py-0.5 font-ui text-[10px] font-medium uppercase tracking-wider ${scoreTone(m.score)}`}>
                      {m.score}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-ink-500">
                    {formatShiftRole(m.chef.vakniveau)} · {m.chef.city ?? "—"}
                    {m.chef.yearsExperience ? ` · ${m.chef.yearsExperience}j` : ""}
                    {/* D1: surface the chef's ★ at the fill moment (aggregate, AVG-safe). */}
                    {m.chef.averageRating != null && (m.chef.ratingCount ?? 0) > 0 ? (
                      <span className="text-amber-700"> · ★ {Number(m.chef.averageRating).toFixed(1)} ({m.chef.ratingCount})</span>
                    ) : null}
                  </p>
                  {/* P3c: tariefmarge at the choice moment (negative = red guard). */}
                  {marginByChef.has(m.chef.id) && (
                    <p className="mt-1">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${marginTone(marginByChef.get(m.chef.id)!.tone)}`}>
                        {marginText(marginByChef.get(m.chef.id)!)}
                        {marginByChef.get(m.chef.id)!.tone === "negative"
                          ? " — negatief"
                          : marginByChef.get(m.chef.id)!.tone === "low"
                            ? " (laag)"
                            : ""}
                      </span>
                    </p>
                  )}
                  {m.reasons.length > 0 && (
                    <ul className="mt-1.5 flex flex-wrap gap-1">
                      {m.reasons.slice(0, 4).map((r) => (
                        <li key={r} className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-700">✓ {r}</li>
                      ))}
                    </ul>
                  )}
                  {m.warnings.length > 0 && (
                    <ul className="mt-1 flex flex-wrap gap-1">
                      {m.warnings.slice(0, 3).map((w) => (
                        <li key={w} className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700">⚠ {w}</li>
                      ))}
                    </ul>
                  )}
                </div>
                {/* Blocked (P3a/klant-blacklist) or negative-margin (P3c-2) chefs lose the
                    one-click button → the matching override-with-reason panel renders below. */}
                {!mayPlan ||
                gateByChef.get(m.chef.id)?.deployable === false ||
                m.warnings.includes("door klant geblokkeerd") ||
                marginByChef.get(m.chef.id)?.tone === "negative" ? null : (
                  <form action={proposeFromDashboard}>
                    <input type="hidden" name="shiftId" value={shift.id} />
                    <input type="hidden" name="chefId" value={m.chef.id} />
                    <input type="hidden" name="matchScore" value={m.score} />
                    <button
                      type="submit"
                      className="shrink-0 rounded-full bg-burgundy px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.14em] text-white hover:bg-burgundy-900"
                    >
                      Stel voor
                    </button>
                  </form>
                )}
              </div>

              {/* Hard-gates (P3a compliance + klant-blacklist): blocked chef → red blocker
                  chips + override-with-reason. One merged panel; the reason posts as
                  overrideReason, which is what BOTH gates in proposePlacement read. */}
              {mayPlan && (gateByChef.get(m.chef.id)?.deployable === false ||
                m.warnings.includes("door klant geblokkeerd")) && (
                <div className="mt-2">
                  <OverrideDeployabilityBlock
                    action={proposeFromDashboard}
                    hidden={{ shiftId: shift.id, chefId: m.chef.id, matchScore: m.score }}
                    blockers={[
                      ...(gateByChef.get(m.chef.id)?.deployable === false ? gateByChef.get(m.chef.id)!.blockers : []),
                      ...(m.warnings.includes("door klant geblokkeerd") ? ["door deze klant geblokkeerd"] : []),
                    ]}
                    cta="Stel voor"
                  />
                </div>
              )}

              {/* P3c-2 margin guard: negative-margin candidate (not gate-blocked) → justify
                  the deliberate loss with a reason (audited placements.margin_override).
                  A gate-blocked chef gets the gate panel above instead — its overrideReason
                  is the field the hard-gates actually read (marginOverrideReason is not). */}
              {mayPlan &&
                gateByChef.get(m.chef.id)?.deployable !== false &&
                !m.warnings.includes("door klant geblokkeerd") &&
                marginByChef.get(m.chef.id)?.tone === "negative" && (
                  <div className="mt-2">
                    <OverrideDeployabilityBlock
                      action={proposeFromDashboard}
                      hidden={{ shiftId: shift.id, chefId: m.chef.id, matchScore: m.score }}
                      blockers={[marginText(marginByChef.get(m.chef.id)!)]}
                      cta="Stel voor"
                      heading="Tariefmarge negatief — toch voorstellen met reden"
                      reasonField="marginOverrideReason"
                      placeholder="Bijv. ‘sleutelklant, accepteren we dit deze keer’"
                    />
                  </div>
                )}
              {/* Contact + outcome logging (DASH-5) — feeds the per-shift timeline */}
              <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-ink-100 pt-2">
                {m.chef.phone && (
                  <a href={`tel:${m.chef.phone.replace(/[^+\d]/g, "")}`} className="rounded-full border border-ink-200 bg-white px-2.5 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-ink-700 hover:border-burgundy hover:text-burgundy">
                    Bel
                  </a>
                )}
                {whatsAppLink(m.chef.phone) && (
                  <a
                    href={whatsAppLink(m.chef.phone)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-full border border-ink-200 bg-white px-2.5 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-ink-700 hover:border-burgundy hover:text-burgundy"
                  >
                    App
                  </a>
                )}
                {m.chef.email && (
                  <a
                    href={`mailto:${m.chef.email}`}
                    className="rounded-full border border-ink-200 bg-white px-2.5 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-ink-700 hover:border-burgundy hover:text-burgundy"
                  >
                    Mail
                  </a>
                )}
                {mayPlan && (
                  <form action={logChefContactFromDashboard} className="flex items-center gap-1">
                    <input type="hidden" name="shiftId" value={shift.id} />
                    <input type="hidden" name="chefId" value={m.chef.id} />
                    <input type="hidden" name="channel" value="phone" />
                    <select name="outcome" aria-label="Contactresultaat" className="rounded border border-ink-200 bg-white px-1.5 py-1 text-[10px] text-ink-700">
                      <option value="spoken">Gesproken</option>
                      <option value="no_answer">Geen gehoor</option>
                      <option value="callback_requested">Wil teruggebeld worden</option>
                      <option value="not_suitable">Niet passend</option>
                      <option value="note_only">Notitie</option>
                    </select>
                    <input name="note" aria-label="Notitie bij contact" placeholder="notitie" className="w-20 rounded border border-ink-200 bg-white px-1.5 py-1 text-[10px] text-ink-700 placeholder-ink-400" />
                    <button
                      type="submit"
                      className="rounded-full border border-burgundy/40 bg-white px-2.5 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-burgundy hover:bg-burgundy/5"
                    >
                      Log
                    </button>
                  </form>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-4 pt-1">
        {mayPlan && (
          <Link
            href={`/admin/business/shifts/${shift.id}`}
            className="inline-flex items-center gap-1 font-ui text-[11px] font-medium uppercase tracking-[0.14em] text-burgundy hover:underline"
          >
            Volledige matchlijst &amp; dienstdetail →
          </Link>
        )}
        <Link
          href={`/admin/business?drawer=timeline&shiftId=${shift.id}`}
          className="inline-flex items-center gap-1 font-ui text-[11px] font-medium uppercase tracking-[0.14em] text-ink-600 hover:text-burgundy hover:underline"
        >
          Tijdlijn
        </Link>
        {/* Client-update entry point — the full in-drawer flow (geruststellen / goedkeuring) lands in P4 */}
        {mayPlan && (
          <Link
            href={`/admin/business/shifts/${shift.id}`}
            className="inline-flex items-center gap-1 font-ui text-[11px] font-medium uppercase tracking-[0.14em] text-ink-600 hover:text-burgundy hover:underline"
          >
            Klant bijwerken
          </Link>
        )}
      </div>
    </div>
  );
}

function startLabel(startsAt: Date | string, endsAt: Date | string): string {
  return `${formatDutchDay(startsAt)} ${formatDutchTime(startsAt)}–${formatDutchTime(endsAt)}`;
}

/** P5a: a shift-context AI prompt — klant · role · when · city · id, so the assistant
 *  routes to the right shift (shifts.find / shifts.suggest_chefs / email.send … all
 *  stay confirm-gated). */
function aiCtx(
  verb: string,
  shift: { id: string; roleNeeded: string; companyName: string | null; startsAt: Date | string; endsAt: Date | string; city: string | null },
): string {
  const when = startLabel(shift.startsAt, shift.endsAt);
  const city = shift.city ? ` in ${shift.city}` : "";
  return `${verb}: ${formatShiftRole(shift.roleNeeded)} bij ${shift.companyName ?? "de klant"} op ${when}${city}? (dienst-id: ${shift.id})`;
}

function opsTone(tone: OpsTone): string {
  switch (tone) {
    case "good":
      return "bg-emerald-100 text-emerald-700";
    case "progress":
      return "bg-blue-100 text-blue-700";
    case "warn":
      return "bg-amber-100 text-amber-800";
    case "muted":
      return "bg-bg-gray text-ink-500";
    default:
      return "bg-ink-100 text-ink-700";
  }
}

/** The travel costs are only known when the shift and the chef both have a place on the map. */
function marginText(m: MarginEstimate): string {
  return `tariefmarge${m.travelCents > 0 ? " na reiskosten" : ""} ${eur(m.marginCents)}`;
}

function marginTone(tone: MarginEstimate["tone"]): string {
  if (tone === "negative") return "bg-red-100 text-red-700";
  if (tone === "low") return "bg-amber-100 text-amber-800";
  return "bg-emerald-100 text-emerald-700";
}

function scoreTone(score: number): string {
  if (score >= 80) return "bg-emerald-100 text-emerald-700";
  if (score >= 60) return "bg-blue-100 text-blue-700";
  if (score >= 40) return "bg-amber-100 text-amber-700";
  return "bg-bg-gray text-ink-500";
}
