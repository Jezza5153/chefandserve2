/**
 * /client/shifts/[shiftId] — THE klant shift hub (PR-KLANT-0 keystone).
 *
 * The hotel's single source of truth for one shift. Sections in fixed order:
 *   1. Header (klant + date/time + role + location)
 *   2. Status + "Wat gebeurt er nu?"
 *   3. Chefs voor deze shift (proposed/confirmed/cancelled cards)
 *   4. Uren (link + status)
 *   5. Feedback (link when applicable)
 *   6. Acties (Wijziging / Annulering aanvragen, until the shift begins)
 *   7. Berichten (client_visible placement_comments)
 *
 * PR-KLANT-0 ships the skeleton + real status/chefs/hours/comments. The
 * interactive bits (comment form, change/cancel modals, rating link) get
 * wired by PR-KLANT-2/3/5 — the section placeholders show "binnenkort"
 * until then so the hub is never a dead end.
 */

import { and, desc, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { ChangeRequestModal } from "./ChangeRequestModal";
import { CancelRequestModal } from "./CancelRequestModal";
import { ChefAvatar } from "./ChefAvatar";
import { ChefFeedbackForm } from "./ChefFeedbackForm";
import { CallOffice } from "@/components/CallOffice";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { WhatHappensNext } from "@/components/client/WhatHappensNext";
import { db } from "@/lib/db/client";
import { recordAuditFromRequest } from "@/lib/audit";
import {
  chefDocuments,
  clients,
  clientShiftChangeRequests,
  placements,
  ratings,
  shifts,
} from "@/lib/db/schema";
import { actionAllowed, clientShiftStatus } from "@/lib/client-shift-labels";
import { COMPANY_RULES } from "@/lib/company-rules";
import { formatDutchDay, formatDutchRange } from "@/lib/dutch-time";
import { formatChefRole, formatSegment } from "@/lib/labels";
import {
  cancelCostsShown,
  cancellationCostForShift,
  cancellationCostText,
  costChangedText,
  OFFICE_CONFIRMS,
  readShownCost,
} from "@/lib/domain/cancellation-cost";
import { clientAgreement, clientPlacements, isAgreed } from "@/lib/domain/client-shifts";
import { addPlacementComment, listVisibleComments } from "@/lib/domain/comments";
import { getMatchReasonsForPlacement } from "@/lib/domain/matching";
import { createShiftChangeRequest } from "@/lib/domain/shift-change-requests";
import { sendEmail } from "@/lib/email";
import { recordEmailMessage } from "@/lib/integrations";
import { lendingNotice } from "@/lib/lending-notice";
import { recipientsFor } from "@/lib/notifications";
import { requireAuth } from "@/lib/permissions";
import { TERMS } from "@/lib/terms";

export const metadata = { title: "Shift", robots: { index: false } };
export const dynamic = "force-dynamic";

async function requireClientSelf() {
  const session = await requireAuth();
  if (session.user.kind !== "client" && !session.user.roles.includes("super_admin")) {
    redirect("/");
  }
  const [c] = await db
    .select({ id: clients.id, companyName: clients.companyName })
    .from(clients)
    .where(eq(clients.userId, session.user.id))
    .limit(1);
  if (!c) redirect("/client");
  return { client: c, session };
}

export default async function ClientShiftHubPage({
  params,
  searchParams,
}: {
  params: Promise<{ shiftId: string }>;
  searchParams: Promise<{ ok?: string; err?: string; fav?: string }>;
}) {
  const { client } = await requireClientSelf();
  const { shiftId } = await params;
  const sp = await searchParams;
  // RATING-LOOP: the favoriet offer derives from the STORED >=4 rating (never the URL).
  let ratedHighChefId: string | null = null;
  if (sp.ok === "rated") {
    const [r] = await db
      .select({ chefId: placements.chefId })
      .from(ratings)
      .innerJoin(placements, eq(placements.id, ratings.placementId))
      .where(and(eq(ratings.clientId, client.id), eq(placements.shiftId, shiftId), gte(ratings.stars, 4)))
      .orderBy(desc(ratings.createdAt))
      .limit(1);
    ratedHighChefId = r?.chefId ?? null;
  }

  // By name: the row also holds the rate of the chef and the notes of the office.
  const [shift] = await db
    .select({
      status: shifts.status,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      roleNeeded: shifts.roleNeeded,
      segment: shifts.segment,
      location: shifts.location,
    })
    .from(shifts)
    .where(and(eq(shifts.id, shiftId), eq(shifts.clientId, client.id)))
    .limit(1);
  if (!shift) notFound();

  // Server action: file a change OR cancel request (kind from the form). Who sends it is looked up
  // again: the page can still be open after logging out.
  async function requestShiftChangeAction(formData: FormData) {
    "use server";
    const { client, session } = await requireClientSelf();
    const kind = String(formData.get("kind") ?? "") === "cancel" ? "cancel" : "change";
    const reason = String(formData.get("reason") ?? "");
    const topic = String(formData.get("topic") ?? "") || null;
    const res = await createShiftChangeRequest({
      shiftId,
      clientId: client.id,
      requestedBy: session.user.id,
      kind,
      reason,
      proposedChange: topic ? { topic } : null,
    });
    redirect(
      res.ok
        ? `/client/shifts/${shiftId}?ok=${kind}`
        : `/client/shifts/${shiftId}?err=${res.error}`,
    );
  }

  // The cancel form that shows what it costs. Nothing is sent when that has changed since the page
  // was opened: the sentence then says what it costs now.
  async function requestCancelAction(_previous: string | null, formData: FormData): Promise<string | null> {
    "use server";
    const { client, session } = await requireClientSelf();
    const res = await createShiftChangeRequest({
      shiftId,
      clientId: client.id,
      requestedBy: session.user.id,
      kind: "cancel",
      reason: String(formData.get("reason") ?? ""),
      shownCost: readShownCost(formData),
    });
    if (!res.ok && res.error === "invalid") return "Vul een reden in van minstens 5 tekens.";
    if (!res.ok && res.error === "cost_changed") {
      revalidatePath(`/client/shifts/${shiftId}`);
      return costChangedText(res.cost);
    }
    redirect(`/client/shifts/${shiftId}?${res.ok ? "ok=cancel" : `err=${res.error}`}`);
  }

  // Server action: klant sends an opmerking about a proposed chef. Writes a
  // placement_comments row (visibility='client_visible'), NEVER placements.notes.
  /* RATING-LOOP: one-tap "vaste favoriet" after a happy rating. Auth IS the lookup,
   * fully: the form carries NOTHING — the chef is re-derived server-side from this
   * klant's own >=4-star rating on THIS shift's placement, so a crafted URL or POST
   * cannot favorite an arbitrary id, a blocked chef, or a chef they never worked with.
   * Capped + audited like the admin-side favorite writes. */
  async function setFavoriteChefAction() {
    "use server";
    const { client, session } = await requireClientSelf();
    // The chef this klant just rated >=4 on this shift — the only favoritable target.
    const [rated] = await db
      .select({ chefId: placements.chefId })
      .from(ratings)
      .innerJoin(placements, eq(placements.id, ratings.placementId))
      .where(
        and(
          eq(ratings.clientId, client.id),
          eq(placements.shiftId, shiftId),
          gte(ratings.stars, 4),
        ),
      )
      .orderBy(desc(ratings.createdAt))
      .limit(1);
    if (!rated?.chefId) redirect(`/client/shifts/${shiftId}?err=favoriet`);

    const [row] = await db
      .select({ fav: clients.favoriteChefIds, blocked: clients.blockedChefIds })
      .from(clients)
      .where(eq(clients.id, client.id))
      .limit(1);
    // Never let a favorite override an (admin-set) block, and cap the list.
    if ((row?.blocked ?? []).includes(rated!.chefId)) redirect(`/client/shifts/${shiftId}?err=favoriet`);
    const next = [...new Set([...(row?.fav ?? []), rated!.chefId])].slice(0, 50);
    await db.update(clients).set({ favoriteChefIds: next }).where(eq(clients.id, client.id));
    await recordAuditFromRequest({
      userId: session.user.id,
      action: "clients.favorite_chef",
      resource: "clients",
      resourceId: client.id,
      after: { chefId: rated!.chefId, via: "rating_flow" },
    });
    redirect(`/client/shifts/${shiftId}?ok=favoriet`);
  }

  async function sendChefComment(formData: FormData) {
    "use server";
    const { client, session } = await requireClientSelf();
    const placementId = String(formData.get("placementId") ?? "");
    const body = String(formData.get("body") ?? "");
    if (!placementId) redirect(`/client/shifts/${shiftId}?err=comment`);

    // Ownership: the placement must be on THIS shift, owned by THIS client.
    const [own] = await db
      .select({ id: placements.id })
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .where(
        and(
          eq(placements.id, placementId),
          eq(placements.shiftId, shiftId),
          eq(shifts.clientId, client.id),
        ),
      )
      .limit(1);
    if (!own) redirect(`/client/shifts/${shiftId}?err=not_found`);

    const res = await addPlacementComment({
      placementId,
      authorUserId: session.user.id,
      authorKind: "client",
      visibility: "client_visible",
      body,
    });

    // Notify admins so they see the klant's opmerking before confirming.
    if (res.ok) {
      const adminEmails = await recipientsFor("client_portal_request");
      if (adminEmails.length > 0) {
        const send = await sendEmail({
          to: adminEmails,
          subject: `Opmerking van ${client.companyName} bij een voorgestelde chef`,
          react: (
            <div>
              <h1>{`${client.companyName} stuurde een opmerking`}</h1>
              <p>{body.trim().slice(0, 1000)}</p>
              <p>
                Bekijk + reageer:{" "}
                <a
                  href={`${process.env.NEXT_PUBLIC_APP_URL}/admin/business/shifts/${shiftId}`}
                >
                  shift-detail
                </a>
                .
              </p>
            </div>
          ),
        });
        if (send.ok) {
          for (const to of adminEmails) {
            await recordEmailMessage({
              providerMessageId: send.id,
              toEmail: to,
              template: "ClientCommentAdminInline",
              eventKey: "client_portal_request",
              entityType: "placements",
              entityId: placementId,
            });
          }
        }
      }
    }

    redirect(
      res.ok
        ? `/client/shifts/${shiftId}?ok=comment`
        : `/client/shifts/${shiftId}?err=comment`,
    );
  }

  // Open change/cancel requests for this shift (one per kind max).
  const openRequests = await db
    .select({ kind: clientShiftChangeRequests.kind })
    .from(clientShiftChangeRequests)
    .where(
      and(
        eq(clientShiftChangeRequests.shiftId, shiftId),
        inArray(clientShiftChangeRequests.status, ["pending", "in_progress"]),
      ),
    );
  const hasOpenChange = openRequests.some((r) => r.kind === "change");
  const hasOpenCancel = openRequests.some((r) => r.kind === "cancel");

  const placementRows = (await clientPlacements([shiftId])).get(shiftId) ?? [];

  // "Waarom voorgesteld?" reasons — only for proposed placements (klant-safe).
  const proposedPlacements = placementRows.filter((p) => p.status === "proposed");
  const reasonsEntries = await Promise.all(
    proposedPlacements.map(
      async (p) => [p.id, await getMatchReasonsForPlacement(p.id)] as const,
    ),
  );
  const reasonsByPlacement = new Map(reasonsEntries);

  // clientVisible + verified photo doc per chef on this shift (PR-KLANT-3 /
  // photo authz). The /api/chef-photo route enforces the same gate server-side.
  const chefIds = [...new Set(placementRows.map((p) => p.chefId))];
  const photoRows = chefIds.length
    ? await db
        .select({ chefId: chefDocuments.chefId, id: chefDocuments.id })
        .from(chefDocuments)
        .where(
          and(
            inArray(chefDocuments.chefId, chefIds),
            eq(chefDocuments.type, "photo"),
            eq(chefDocuments.clientVisible, true),
            isNotNull(chefDocuments.verifiedAt),
            isNull(chefDocuments.deletedAt),
          ),
        )
        .orderBy(desc(chefDocuments.createdAt))
    : [];
  const photoByChef = new Map<string, string>();
  for (const p of photoRows) if (!photoByChef.has(p.chefId)) photoByChef.set(p.chefId, p.id);

  const { best, label } = clientShiftStatus(shift.status, placementRows);
  const cancelled = shift.status === "cancelled";
  // Why there is nothing left to change or cancel, if so.
  const closed = cancelled
    ? "Deze shift is geannuleerd, dus er valt niets meer te wijzigen."
    : shift.startsAt.getTime() <= Date.now()
      ? "Deze shift is al begonnen of voorbij. Wijzigen of annuleren kan niet meer via het portaal. Moet er toch iets gebeuren?"
      : null;

  const cancelCost =
    closed || !cancelCostsShown() ? null : await cancellationCostForShift(shiftId, client.id, new Date());

  // Comments visible to the klant across all placements on this shift
  const commentBlocks = await Promise.all(
    placementRows.map((p) =>
      listVisibleComments(p.id, { kind: "client" }),
    ),
  );
  const clientComments = commentBlocks.flat();

  return (
    <div className="break-words">
      <div className="mb-4">
        <Link
          href="/client/shifts"
          className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
        >
          ← Mijn shifts
        </Link>
      </div>

      {/* 1. Header */}
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Shift
      </p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">
        {formatChefRole(shift.roleNeeded)}
        {shift.segment ? (
          <span className="text-ink-500"> · {formatSegment(shift.segment)}</span>
        ) : null}
      </h1>
      <p className="mt-2 text-sm text-ink-700">
        {formatDutchRange(shift.startsAt, shift.endsAt, { weekday: "long", day: "numeric", month: "long" }).replace(
          " · ",
          ", ",
        )}
      </p>
      {shift.location ? (
        <p className="mt-1 text-sm text-ink-500">{shift.location}</p>
      ) : null}

      {(sp.ok === "change" && hasOpenChange) || (sp.ok === "cancel" && hasOpenCancel) ? (
        <p role="status" className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          ✓ Je {sp.ok === "cancel" ? "annulerings" : "wijzigings"}verzoek is
          verstuurd. Chef &amp; Serve neemt contact met je op.
        </p>
      ) : null}
      {sp.ok === "comment" ? (
        <p role="status" className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          ✓ Je opmerking is verstuurd. Chef &amp; Serve neemt die mee.
        </p>
      ) : null}
      {sp.ok === "rated" ? (
        <div className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <p role="status">✓ Bedankt voor je feedback over de chef. Chef &amp; Serve neemt die mee.</p>
          {ratedHighChefId ? (
            <form action={setFavoriteChefAction} className="mt-2">
              <SubmitButton className="rounded-full border border-emerald-600 bg-white px-3.5 py-1.5 font-ui text-[11px] font-medium uppercase tracking-[0.12em] text-emerald-800 hover:bg-emerald-100">
                ★ Zet deze chef als vaste favoriet
              </SubmitButton>
              <span className="ml-2 text-xs text-emerald-700">
                Favorieten krijgen voorrang bij het inplannen voor jullie.
              </span>
            </form>
          ) : null}
        </div>
      ) : null}
      {sp.ok === "favoriet" ? (
        <p role="status" className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          ★ Vastgelegd — deze chef krijgt voorrang bij jullie volgende aanvragen.
        </p>
      ) : null}
      {sp.err === "duplicate" ? (
        <p role="alert" className="mt-4 rounded border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          Je hebt al een verzoek van dit type openstaan voor deze shift. We
          nemen dit mee en koppelen z.s.m. terug.
        </p>
      ) : null}
      {sp.err === "closed" && closed ? (
        <p role="alert" className="mt-4 rounded border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          Je verzoek is niet verstuurd. {closed} {cancelled ? null : <CallOffice />}
        </p>
      ) : null}
      {sp.err && sp.err !== "duplicate" && !(sp.err === "closed" && closed) ? (
        <p role="alert" className="mt-4 rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          {sp.err === "invalid"
            ? "Je verzoek is niet verstuurd. Vul een reden in van minstens 5 tekens."
            : sp.err === "favoriet"
              ? "Er is niets veranderd: deze chef kun je hier niet als favoriet zetten."
              : "Er ging iets mis bij het versturen. Probeer het opnieuw. Lukt het niet?"}{" "}
          {sp.err === "invalid" ? null : <CallOffice />}
        </p>
      ) : null}

      {/* 2. Status + Wat gebeurt er nu? */}
      <div className="mt-6">
        <WhatHappensNext
          humanStatus={label.humanStatus}
          nextStep={label.nextStep}
          tone={
            label.allowedActions.includes("sign_hours") ||
            label.allowedActions.includes("rate_chef")
              ? "action"
              : label.humanStatus === "Afgerond"
                ? "done"
                : "neutral"
          }
        />
        {actionAllowed(label, "contact") ? (
          <p className="mt-3 text-sm text-ink-700">
            Vragen? <CallOffice />
          </p>
        ) : null}
      </div>

      {/* 3. Chefs */}
      <section className="mt-8">
        <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
          Chef{placementRows.length === 1 ? "" : "s"} voor deze shift
        </h2>
        {placementRows.length === 0 ? (
          <p className="mt-3 rounded-lg border border-ink-200 bg-white p-5 text-sm text-ink-500">
            {cancelled
              ? "Er stond geen chef op deze shift."
              : "Nog geen chef voorgesteld. Chef & Serve zoekt een match."}
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
            {placementRows.map(({ chefName, chefVakniveau, chefYears, ...p }) => (
              <li
                key={p.id}
                className={`rounded-lg border p-5 ${
                  ["cancelled", "rejected", "no_show"].includes(p.status)
                    ? "border-ink-200 bg-bg-gray opacity-70"
                    : "border-ink-200 bg-white"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <ChefAvatar
                      photoId={photoByChef.get(p.chefId) ?? null}
                      name={chefName}
                    />
                    <div className="min-w-0 break-words">
                      <h3 className="font-serif text-lg text-ink-900">{chefName}</h3>
                      <p className="mt-0.5 text-sm text-ink-500">
                        {formatChefRole(chefVakniveau)}
                        {chefYears ? ` · ${chefYears} jaar ervaring` : ""}
                      </p>
                    </div>
                  </div>
                  <PlacementPill status={p.status} />
                </div>
                <AgreementLines agreement={clientAgreement(p)} />
                {isAgreed(p) ? (
                  <LendingLine
                    text={lendingNotice({ startsAt: shift.startsAt, employmentType: p.chefEmploymentType })}
                  />
                ) : null}
                {p.status === "proposed" ? (
                  <div className="mt-3">
                    <p className="text-xs text-ink-500">
                      Dit is het voorstel dat Chef &amp; Serve nu bekijkt. Je kunt
                      een opmerking meesturen — Maarten of Gina neemt die mee
                      vóór de shift definitief wordt bevestigd.
                    </p>
                    {(reasonsByPlacement.get(p.id) ?? []).length > 0 ? (
                      <div className="mt-3">
                        <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
                          Waarom voorgesteld?
                        </p>
                        <ul className="mt-1.5 space-y-1">
                          {(reasonsByPlacement.get(p.id) ?? []).map((reason) => (
                            <li
                              key={reason}
                              className="flex items-start gap-2 text-sm text-ink-700"
                            >
                              <span className="mt-1 text-burgundy">•</span>
                              {reason}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    <ChefFeedbackForm placementId={p.id} action={sendChefComment} />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 4. Uren */}
      <section className="mt-8">
        <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
          Uren
        </h2>
        {placementRows.some((p) => p.hoursStatus && !["draft", "void"].includes(p.hoursStatus)) ? (
          <Link
            href={`/client/shifts/${shiftId}/hours`}
            className="mt-3 flex items-center justify-between rounded-lg border border-ink-200 bg-white p-4 hover:border-burgundy/40"
          >
            <span className="text-sm text-ink-900">Bekijk &amp; controleer uren</span>
            <span className="font-ui text-[10px] uppercase tracking-[0.15em] text-burgundy">
              Open →
            </span>
          </Link>
        ) : (
          <p className="mt-3 rounded-lg border border-ink-200 bg-bg-gray p-4 text-sm text-ink-500">
            {cancelled || best?.hoursStatus === "void"
              ? "Er zijn geen uren voor deze shift."
              : "Nog geen uren ingediend. De chef vult dit in na de shift."}
          </p>
        )}
      </section>

      {/* 5. Feedback */}
      {actionAllowed(label, "rate_chef") && best ? (
        <section className="mt-8">
          <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            Feedback
          </h2>
          <Link
            href={`/client/shifts/${shiftId}/rate`}
            className="mt-3 flex items-center justify-between rounded-lg border border-ink-200 bg-white p-4 hover:border-burgundy/40"
          >
            <span className="text-sm text-ink-900">
              Geef feedback over {best.chefName}
            </span>
            <span className="font-ui text-[10px] uppercase tracking-[0.15em] text-burgundy">
              Geef feedback →
            </span>
          </Link>
          <p className="mt-1 text-xs text-ink-500">
            Alleen zichtbaar voor Chef &amp; Serve.
          </p>
        </section>
      ) : null}

      {/* 6. Acties */}
      <section className="mt-8">
        <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
          Acties
        </h2>
        {closed ? (
          <p className="mt-3 text-sm text-ink-500">
            {closed} {cancelled ? null : <CallOffice />}
          </p>
        ) : (
          <div className="mt-3 flex flex-wrap items-start gap-2">
            <ChangeRequestModal
              action={requestShiftChangeAction}
              hasOpenRequest={hasOpenChange}
            />
            <CancelRequestModal
              action={requestShiftChangeAction}
              hasOpenRequest={hasOpenCancel}
              cost={
                cancelCost && {
                  text: cancellationCostText(cancelCost),
                  rule: COMPANY_RULES.clientCancels.text,
                  confirms: OFFICE_CONFIRMS,
                  termsPath: TERMS.path,
                  percent: cancelCost.percent,
                  cents: cancelCost.cents,
                  send: requestCancelAction,
                }
              }
            />
          </div>
        )}
        {hasOpenChange || hasOpenCancel ? (
          <p className="mt-2 text-xs text-ink-500">
            Je hebt al een verzoek openstaan voor deze shift. We koppelen z.s.m.
            terug — je vindt de status onder{" "}
            <Link href="/client/requests" className="text-burgundy hover:underline">
              Mijn aanvragen
            </Link>
            .
          </p>
        ) : closed ? null : (
          <p className="mt-2 text-xs text-ink-500">
            Iets wijzigen of de shift annuleren? Dien een verzoek in — Chef &amp;
            Serve stemt het af met de ingeplande chef.
          </p>
        )}
      </section>

      {/* 7. Berichten */}
      {clientComments.length > 0 ? (
        <section className="mt-8">
          <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            Berichten
          </h2>
          <ul className="mt-3 space-y-2">
            {clientComments.map((c) => (
              <li
                key={c.id}
                className="rounded border border-ink-200 bg-white px-4 py-2 text-sm"
              >
                <p className="text-ink-900">{c.body}</p>
                <p className="mt-1 text-[11px] text-ink-500">
                  {c.authorKind === "admin" ? "Chef & Serve" : "Jij"} ·{" "}
                  {formatDutchDay(c.createdAt, {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function AgreementLines({ agreement }: { agreement: ReturnType<typeof clientAgreement> }) {
  if (!agreement) return null;
  const { rate, confirmedOn, termsVersion, termsPath } = agreement;
  return (
    <div className="mt-3 space-y-0.5 text-sm text-ink-700">
      {rate ? <p>Tarief {rate}</p> : null}
      {confirmedOn ? <p>Bevestigd op {confirmedOn}</p> : null}
      {termsVersion && termsPath ? (
        <p>
          <Link href={termsPath} className="text-burgundy hover:underline">
            Algemene voorwaarden versie {termsVersion}
          </Link>
        </p>
      ) : termsVersion ? (
        <p>Algemene voorwaarden versie {termsVersion}. Vraag kantoor om de tekst van deze versie.</p>
      ) : null}
    </div>
  );
}

function LendingLine({ text }: { text: string | null }) {
  return text ? <p className="mt-3 text-xs text-ink-500">{text}</p> : null;
}

function PlacementPill({ status }: { status: string }) {
  const labels: Record<string, string> = {
    proposed: "Voorgesteld",
    accepted: "Toegezegd",
    confirmed: "Bevestigd",
    cancelled: "Geannuleerd",
    rejected: "Niet beschikbaar",
    no_show: "No-show",
    completed: "Afgerond",
  };
  const tone =
    status === "confirmed"
      ? "bg-emerald-100 text-emerald-700"
      : status === "accepted"
        ? "bg-blue-100 text-blue-700"
        : status === "proposed"
          ? "bg-amber-100 text-amber-800"
          : status === "completed"
            ? "bg-bg-gray text-ink-700"
            : "bg-bg-gray text-ink-500";
  return (
    <span
      className={`shrink-0 rounded-full px-2.5 py-1 font-ui text-[9px] font-medium uppercase tracking-wider ${tone}`}
    >
      {labels[status] ?? status}
    </span>
  );
}
