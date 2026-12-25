/**
 * /client/requests — PR-KLANT-2.
 *
 * Two lists so the klant always knows where things stand and never feels
 * trapped:
 *   A. Mijn aanvragen — portal submissions (with status, next step, and a
 *      retract action while still new/triaged).
 *   B. Wijzigings- & annuleringsverzoeken — change/cancel requests filed on
 *      existing shifts, with their decision status.
 *
 * Ownership is the auth lookup (session.user.id → clients.userId); a submission is
 * "mine" by its `clientId`.
 */

import { and, desc, eq } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";

import {
  RequestNextStep,
  RequestStatusBadge,
  requestDayWords,
  requestRoleWords,
} from "../_components/RequestStatusBadge";
import { CallOffice } from "@/components/CallOffice";
import { fieldClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { TypedForm } from "@/components/forms/TypedForm";
import { db } from "@/lib/db/client";
import {
  clientShiftChangeRequests,
  clientSubmissions,
  clients,
  shifts,
} from "@/lib/db/schema";
import { readRequestDetails, requestTimes } from "@/lib/domain/portal-request-details";
import { cancelClientSubmission } from "@/lib/domain/shift-change-requests";
import { formatDutchDay } from "@/lib/dutch-time";
import { formatShiftRole } from "@/lib/labels";
import { requireAuth } from "@/lib/permissions";

export const metadata = { title: "Mijn aanvragen", robots: { index: false } };
export const dynamic = "force-dynamic";

async function getOwnClient(userId: string) {
  const [c] = await db
    .select({ id: clients.id, companyName: clients.companyName })
    .from(clients)
    .where(eq(clients.userId, userId))
    .limit(1);
  return c ?? null;
}

async function cancelSubmission(formData: FormData) {
  "use server";
  const session = await requireAuth();
  const c = await getOwnClient(session.user.id);
  if (!c) redirect("/client/requests?err=no-profile");

  const submissionId = String(formData.get("submissionId") ?? "");
  const reason = String(formData.get("reason") ?? "");
  if (!submissionId) redirect("/client/requests");

  const res = await cancelClientSubmission({
    submissionId,
    client: c,
    requestedBy: session.user.id,
    reason,
  });
  redirect(
    res.ok ? "/client/requests?ok=cancelled" : `/client/requests?err=${res.error}`,
  );
}

export default async function ClientRequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; err?: string }>;
}) {
  const session = await requireAuth("/client/requests");
  const sp = await searchParams;
  const c = await getOwnClient(session.user.id);
  if (!c) {
    return (
      <div>
        <h1 className="font-serif text-3xl text-ink-900">Geen profiel gevonden</h1>
        <p className="mt-4 text-sm text-ink-700">
          Er is nog geen klantprofiel aan je account gekoppeld. Wij zetten dat voor je goed. <CallOffice />
        </p>
      </div>
    );
  }

  // A. Portal submissions that are "mine"
  const submissions = await db
    .select()
    .from(clientSubmissions)
    .where(
      and(
        eq(clientSubmissions.source, "client_portal"),
        // PR-AUDIT-1: scope by owner FK, not the non-unique companyName.
        eq(clientSubmissions.clientId, c.id),
      ),
    )
    .orderBy(desc(clientSubmissions.createdAt))
    .limit(50);

  // B. Shift change/cancel requests
  const shiftRequests = await db
    .select({
      r: clientShiftChangeRequests,
      shiftRole: shifts.roleNeeded,
      shiftStart: shifts.startsAt,
      shiftEnd: shifts.endsAt,
    })
    .from(clientShiftChangeRequests)
    .innerJoin(shifts, eq(shifts.id, clientShiftChangeRequests.shiftId))
    .where(eq(clientShiftChangeRequests.clientId, c.id))
    .orderBy(desc(clientShiftChangeRequests.createdAt))
    .limit(50);

  const flashOk = sp.ok === "cancelled" ? "✓ Aanvraag ingetrokken." : null;
  const flashErr =
    sp.err === "wrong_status"
      ? "Deze aanvraag is al in behandeling genomen en kan niet meer worden ingetrokken. Toch stoppen?"
      : sp.err === "not_owner"
        ? "Deze aanvraag hoort niet bij jouw account."
        : sp.err === "no-profile"
          ? "Geen klantprofiel gevonden."
          : null;

  return (
    <div className="break-words">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Mijn aanvragen
      </p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">
        Aanvragen &amp; verzoeken
      </h1>
      <p className="mt-2 text-sm text-ink-500">
        De status van alles wat je hebt aangevraagd — en wat de volgende stap is.
      </p>

      {flashOk ? (
        <p role="status" className="mt-4 rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          {flashOk}
        </p>
      ) : null}
      {flashErr ? (
        <p role="alert" className="mt-4 rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          {flashErr}
          {sp.err === "wrong_status" ? (
            <>
              {" "}
              <CallOffice />
            </>
          ) : null}
        </p>
      ) : null}

      {/* A. Submissions */}
      <section className="mt-8">
        <div className="flex flex-wrap items-center justify-between gap-x-4">
          <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            Personeelsaanvragen ({submissions.length})
          </h2>
          <Link
            href="/client/request"
            className="inline-flex min-h-11 items-center font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
          >
            + Nieuwe aanvraag
          </Link>
        </div>

        {submissions.length === 0 ? (
          <div className="mt-3 rounded-lg border border-ink-200 bg-white p-6 text-center">
            <p className="text-sm text-ink-500">Nog geen aanvragen.</p>
            <Link
              href="/client/request"
              className="mt-3 inline-flex min-h-11 items-center rounded-full bg-burgundy px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900"
            >
              Dien je eerste aanvraag in →
            </Link>
          </div>
        ) : (
          <ul className="mt-3 space-y-2">
            {submissions.map((s) => {
              const canCancel = s.status === "new" || s.status === "triaged";
              const times = requestTimes(readRequestDetails(s.rawPayload));
              return (
                <li
                  key={s.id}
                  className="rounded-lg border border-ink-200 bg-white p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 break-words">
                      <p className="font-serif text-base text-ink-900">
                        {requestRoleWords(s.roleRequested)}
                        {s.headcount ? ` · ${s.headcount} pers.` : ""}
                      </p>
                      <p className="mt-0.5 text-xs text-ink-500">
                        {requestDayWords(s.dateNeeded) || "Datum n.t.b."}
                      </p>
                      {times ? <p className="text-xs text-ink-500">Tijden: {times}</p> : null}
                      <p className="mt-1 text-xs text-ink-700">
                        <RequestNextStep status={s.status} />
                      </p>
                      {s.convertedToShiftId ? (
                        <Link
                          href={`/client/shifts/${s.convertedToShiftId}`}
                          className="mt-1 inline-flex min-h-11 items-center font-ui text-[10px] uppercase tracking-[0.15em] text-burgundy hover:underline"
                        >
                          Omgezet naar dienst — bekijk dienst →
                        </Link>
                      ) : null}
                    </div>
                    <RequestStatusBadge status={s.status} />
                  </div>

                  {canCancel ? (
                    <details className="mt-3">
                      <summary className="min-h-11 cursor-pointer py-3 font-ui text-[10px] uppercase tracking-[0.15em] text-burgundy hover:underline">
                        Aanvraag intrekken
                      </summary>
                      <TypedForm action={cancelSubmission} className="mt-2">
                        <input type="hidden" name="submissionId" value={s.id} />
                        <textarea
                          name="reason"
                          aria-label="Reden (optioneel)"
                          rows={2}
                          placeholder="Reden (optioneel) — helpt ons je beter te begrijpen"
                          className={`${fieldClass} placeholder-ink-500`}
                        />
                        <SubmitButton className="mt-2 rounded-full border border-red-300 bg-white px-4 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-red-700 hover:bg-red-50">
                          Bevestig intrekken
                        </SubmitButton>
                      </TypedForm>
                    </details>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* B. Shift change/cancel requests */}
      {shiftRequests.length > 0 ? (
        <section className="mt-10">
          <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            Wijzigings- &amp; annuleringsverzoeken ({shiftRequests.length})
          </h2>
          <ul className="mt-3 space-y-2">
            {shiftRequests.map(({ r, shiftRole, shiftStart }) => (
              <li
                key={r.id}
                className="rounded-lg border border-ink-200 bg-white p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 break-words">
                    <p className="font-serif text-base text-ink-900">
                      {r.kind === "cancel" ? "Annulering" : "Wijziging"} ·{" "}
                      {formatShiftRole(shiftRole)}
                    </p>
                    <p className="mt-0.5 text-xs text-ink-500">
                      {formatDutchDay(shiftStart)}
                    </p>
                    <p className="mt-1 text-xs text-ink-700">{r.reason}</p>
                    {r.decisionNotes ? (
                      <p className="mt-1 text-xs text-ink-500">
                        Reactie Chef &amp; Serve: {r.decisionNotes}
                      </p>
                    ) : null}
                  </div>
                  <ShiftRequestPill status={r.status} kind={r.kind} />
                </div>
                <Link
                  href={`/client/shifts/${r.shiftId}`}
                  className="mt-1 inline-flex min-h-11 items-center font-ui text-[10px] uppercase tracking-[0.15em] text-burgundy hover:underline"
                >
                  Bekijk shift →
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function ShiftRequestPill({ status, kind }: { status: string; kind: string }) {
  const labels: Record<string, string> = {
    pending: "Aangevraagd",
    in_progress: "In behandeling",
    // The office agrees to a change by making it.
    approved: kind === "cancel" ? "Geannuleerd" : "Doorgevoerd",
    rejected: "Niet doorgevoerd",
  };
  const tone =
    status === "approved"
      ? "bg-emerald-100 text-emerald-700"
      : status === "rejected"
        ? "bg-bg-gray text-ink-500"
        : "bg-amber-100 text-amber-800";
  return (
    <span
      className={`shrink-0 rounded-full px-2.5 py-1 font-ui text-[9px] font-medium uppercase tracking-wider ${tone}`}
    >
      {labels[status] ?? status}
    </span>
  );
}
