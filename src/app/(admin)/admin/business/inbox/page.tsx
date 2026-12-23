import { and, desc, eq, inArray, ne, or } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";

import { fieldClass } from "@/components/forms/Fields";
import { db } from "@/lib/db/client";
import {
  chefSubmissions,
  clientShiftChangeRequests,
  clientSubmissions,
  clients,
  shifts,
} from "@/lib/db/schema";
import { SHIFT_CHANGE_TOPICS } from "@/lib/client-shift-labels";
import { formatDutchDateTime, formatDutchDay } from "@/lib/dutch-time";
import { shownCostText } from "@/lib/domain/cancellation-cost";
import { openPortalRequest } from "@/lib/domain/conversions";
import { isErasedResubmission } from "@/lib/domain/privacy-subject";
import { requestRoleLabel } from "@/lib/domain/request-role";
import { decideShiftChangeRequest } from "@/lib/domain/shift-change-requests";
import { formatSegment, formatShiftRole } from "@/lib/labels";
import { requirePermission } from "@/lib/permissions";

import { PortalRequests } from "./PortalRequests";

export const metadata = { title: "Inbox" };

/** Possible filter values. Mirrors `submission_status` enum minus the all-purpose meta. */
type FilterStatus =
  | "all"
  | "new"
  | "triaged"
  | "converted"
  | "rejected"
  | "duplicate"
  | "cancelled_by_client";
type FilterKind = "all" | "chef" | "client";

async function decideShiftRequest(formData: FormData) {
  "use server";
  const session = await requirePermission("inbox", "triage");
  const requestId = String(formData.get("requestId") ?? "");
  const decision =
    String(formData.get("decision") ?? "") === "approved" ? "approved" : "rejected";
  const decisionNotes = String(formData.get("decisionNotes") ?? "");
  if (!requestId) redirect("/admin/business/inbox");
  const res = await decideShiftChangeRequest({
    requestId,
    decidedBy: session.user.id,
    decision,
    decisionNotes,
  });
  if (!res.ok) redirect(`/admin/business/inbox?decided=${res.error === "started" ? "started" : "gone"}`);
  if (decision === "rejected") redirect("/admin/business/inbox?decided=rejected");
  redirect(
    `/admin/business/inbox?decided=${res.kind === "cancel" ? "cancelled" : "agreed"}&shift=${res.shiftId}`,
  );
}

const CHANGE_BY_HAND =
  "Overleg met de chef, annuleer deze dienst en maak een nieuwe met de juiste gegevens.";

const CANCEL_TOO_LATE =
  "Deze dienst is al begonnen of voorbij, dus via dit verzoek kun je hem niet meer annuleren. Bel de klant en wijs het verzoek af. Is er echt niet gewerkt? Annuleer de dienst dan op de pagina van de dienst.";

/** What the last decision did, and what is left to do. */
const DECIDED: Record<string, string> = {
  agreed: `Akkoord gegeven. Er is nog niets aangepast. ${CHANGE_BY_HAND}`,
  cancelled: "De dienst is geannuleerd.",
  rejected: "Verzoek afgewezen. De dienst blijft zoals hij was.",
  started: `Er is niets veranderd. ${CANCEL_TOO_LATE}`,
  gone: "Er is niets veranderd: dit verzoek is al behandeld of bestaat niet meer.",
};

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: FilterStatus;
    kind?: FilterKind;
    clientId?: string;
    decided?: string;
    shift?: string;
  }>;
}) {
  await requirePermission("inbox", "triage");
  const params = await searchParams;
  // Wave 3: per-klant drill-down from the clients list. When scoped to one klant we
  // show ALL of their requests (any status), chef submissions are irrelevant.
  const clientId = params.clientId?.trim() || null;
  const status: FilterStatus = clientId ? "all" : params.status ?? "new";
  const kind: FilterKind = clientId ? "client" : params.kind ?? "all";

  const scopedClient = clientId
    ? (await db.select({ name: clients.companyName }).from(clients).where(eq(clients.id, clientId)).limit(1))[0] ?? null
    : null;

  // On the first screen the requests of clients we have stand on their own, whatever their status.
  const portalApart = !clientId && kind !== "chef" && status === "new";

  /* ----- queries ----------------------------------------------------- */
  const chefRowsPromise =
    kind === "client"
      ? Promise.resolve([])
      : db
          .select({
            id: chefSubmissions.id,
            kind: chefSubmissions.id, // placeholder; we set "chef" below
            fullName: chefSubmissions.fullName,
            email: chefSubmissions.email,
            phone: chefSubmissions.phone,
            rolesRequested: chefSubmissions.rolesRequested,
            notes: chefSubmissions.notes,
            status: chefSubmissions.status,
            rejectedReason: chefSubmissions.rejectedReason,
            createdAt: chefSubmissions.createdAt,
          })
          .from(chefSubmissions)
          .where(status === "all" ? undefined : eq(chefSubmissions.status, status))
          .orderBy(desc(chefSubmissions.createdAt))
          .limit(50);

  const clientRowsPromise =
    kind === "chef"
      ? Promise.resolve([])
      : db
          .select({
            id: clientSubmissions.id,
            kind: clientSubmissions.id,
            companyName: clientSubmissions.companyName,
            contactName: clientSubmissions.contactName,
            email: clientSubmissions.email,
            phone: clientSubmissions.phone,
            roleRequested: clientSubmissions.roleRequested,
            segment: clientSubmissions.segment,
            headcount: clientSubmissions.headcount,
            notes: clientSubmissions.notes,
            status: clientSubmissions.status,
            rejectedReason: clientSubmissions.rejectedReason,
            createdAt: clientSubmissions.createdAt,
          })
          .from(clientSubmissions)
          .where(
            clientId
              ? or(eq(clientSubmissions.clientId, clientId), eq(clientSubmissions.convertedToClientId, clientId))
              : status === "all"
                ? undefined
                : and(
                    eq(clientSubmissions.status, status),
                    portalApart ? ne(clientSubmissions.source, "client_portal") : undefined,
                  ),
          )
          .orderBy(desc(clientSubmissions.createdAt))
          .limit(50);

  const portalRowsPromise = portalApart
    ? db
        .select({
          id: clientSubmissions.id,
          companyName: clientSubmissions.companyName,
          clientName: clients.companyName,
          roleRequested: clientSubmissions.roleRequested,
          segment: clientSubmissions.segment,
          dateNeeded: clientSubmissions.dateNeeded,
          headcount: clientSubmissions.headcount,
        })
        .from(clientSubmissions)
        .leftJoin(clients, eq(clients.id, clientSubmissions.clientId))
        .where(openPortalRequest)
        .orderBy(clientSubmissions.dateNeeded, clientSubmissions.createdAt, clientSubmissions.id)
    : Promise.resolve([]);

  const [chefRows, clientRows, portalRows] = await Promise.all([chefRowsPromise, clientRowsPromise, portalRowsPromise]);

  // PR-KLANT-2: open klant shift change/cancel requests needing a decision.
  const openShiftRequests = await db
    .select({
      r: clientShiftChangeRequests,
      companyName: clients.companyName,
      shiftRole: shifts.roleNeeded,
      shiftStart: shifts.startsAt,
      shiftStatus: shifts.status,
      shiftId: shifts.id,
    })
    .from(clientShiftChangeRequests)
    .innerJoin(clients, eq(clients.id, clientShiftChangeRequests.clientId))
    .innerJoin(shifts, eq(shifts.id, clientShiftChangeRequests.shiftId))
    .where(
      clientId
        ? and(
            eq(clientShiftChangeRequests.clientId, clientId),
            inArray(clientShiftChangeRequests.status, ["pending", "in_progress"]),
          )
        : inArray(clientShiftChangeRequests.status, ["pending", "in_progress"]),
    )
    .orderBy(desc(clientShiftChangeRequests.createdAt))
    .limit(25);
  const now = Date.now();
  const pendingShiftRequests = openShiftRequests.map((q) => ({
    ...q,
    tooLate:
      q.r.kind === "cancel" && q.shiftStatus !== "cancelled" && q.shiftStart.getTime() <= now,
  }));

  type Row = {
    kind: "chef" | "client";
    id: string;
    title: string;
    subtitle: string;
    meta: string;
    status: string;
    /** AVG: quarantined re-import from an erased subject — needs human review. */
    quarantined: boolean;
    createdAt: Date;
  };

  const rows: Row[] = [
    ...chefRows.map((r) => ({
      kind: "chef" as const,
      id: r.id,
      title: r.fullName ?? "(naamloos)",
      subtitle: r.email ?? r.phone ?? "—",
      meta: r.rolesRequested ?? "Chef-aanmelding",
      status: r.status,
      quarantined: isErasedResubmission(r.rejectedReason),
      createdAt: r.createdAt,
    })),
    ...clientRows.map((r) => ({
      kind: "client" as const,
      id: r.id,
      title: r.companyName ?? r.contactName ?? "(naamloos)",
      subtitle: r.email ?? r.phone ?? "—",
      meta:
        [
          r.roleRequested ? requestRoleLabel(r.roleRequested) : null,
          r.headcount ? `${r.headcount}p` : null,
          formatSegment(r.segment),
        ]
          .filter(Boolean)
          .join(" · ") || "Klant-aanvraag",
      status: r.status,
      quarantined: isErasedResubmission(r.rejectedReason),
      createdAt: r.createdAt,
    })),
  ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  /* ----- view -------------------------------------------------------- */
  return (
    <div className="mx-auto max-w-5xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Operations
      </p>
      <h1 className="mt-3 font-serif text-4xl text-ink-900 md:text-5xl">
        {scopedClient ? `Aanvragen — ${scopedClient.name}` : "Inbox"}
      </h1>
      {scopedClient ? (
        <p className="mt-2 text-sm text-ink-500">
          Alle aanvragen &amp; verzoeken van deze klant ·{" "}
          <Link href="/admin/business/inbox" className="text-burgundy underline-offset-4 hover:underline">
            terug naar de volledige inbox
          </Link>
        </p>
      ) : null}
      <p className="mt-4 text-sm text-ink-700 md:text-base">
        Aanmeldingen van chefs (work-with-us) en klanten (contact-us). Stuur
        Jotform webhooks naar{" "}
        <code className="rounded bg-bg-gray px-1.5 py-0.5 text-xs">
          /api/intake/chef
        </code>{" "}
        en{" "}
        <code className="rounded bg-bg-gray px-1.5 py-0.5 text-xs">
          /api/intake/client
        </code>
        .
      </p>

      {params.decided && DECIDED[params.decided] ? (
        <p className="mt-6 rounded border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          {DECIDED[params.decided]}{" "}
          {params.shift ? (
            <Link
              href={`/admin/business/shifts/${encodeURIComponent(params.shift)}`}
              className="font-medium underline"
            >
              Open de dienst
            </Link>
          ) : null}
        </p>
      ) : null}

      {/* PR-KLANT-2: klant shift change/cancel requests needing a decision */}
      {pendingShiftRequests.length > 0 ? (
        <section className="mt-8 rounded-lg border border-amber-300 bg-amber-50/60 p-5">
          <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            Klant-verzoeken — wijzigen / annuleren ({pendingShiftRequests.length})
          </h2>
          <p className="mt-1 text-sm text-ink-700">
            Er kunnen al chefs gevraagd of ingepland zijn. Bij elk verzoek staat wat er
            gebeurt en wat je zelf doet.
          </p>
          <ul className="mt-4 space-y-3">
            {pendingShiftRequests.map(({ r, companyName, shiftRole, shiftStart, shiftId, tooLate }) => (
              <li key={r.id} className="rounded-lg border border-ink-200 bg-white p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="font-serif text-base text-ink-900">
                    {r.kind === "cancel" ? "Annulering" : "Wijziging"} ·{" "}
                    {companyName}
                  </p>
                  <Link
                    href={`/admin/business/shifts/${shiftId}`}
                    className="font-ui text-[10px] uppercase tracking-[0.15em] text-burgundy hover:underline"
                  >
                    {formatShiftRole(shiftRole)} ·{" "}
                    {formatDutchDay(shiftStart, { day: "numeric", month: "short" })}{" "}
                    →
                  </Link>
                </div>
                <p className="mt-1 text-sm text-ink-700">{r.reason}</p>
                {r.proposedChange &&
                typeof r.proposedChange === "object" &&
                "topic" in (r.proposedChange as Record<string, unknown>) ? (
                  <p className="mt-0.5 text-xs text-ink-500">
                    Onderwerp:{" "}
                    {SHIFT_CHANGE_TOPICS[String((r.proposedChange as Record<string, unknown>).topic)] ??
                      SHIFT_CHANGE_TOPICS.other}
                  </p>
                ) : null}
                {r.kind === "cancel" && r.shownCostPercent !== null ? (
                  <p className="mt-0.5 text-xs text-ink-500">
                    Kosten getoond aan de klant:{" "}
                    {shownCostText({ percent: r.shownCostPercent, cents: r.shownCostCents })}
                  </p>
                ) : null}
                <p className="mt-3 rounded bg-bg-gray px-3 py-2 text-xs text-ink-700">
                  {tooLate
                    ? CANCEL_TOO_LATE
                    : r.kind === "cancel"
                      ? "De dienst wordt meteen geannuleerd zodra je op “Dienst annuleren” drukt. De klant en alle chefs die gevraagd of ingepland zijn, krijgen bericht."
                      : `Akkoord geven verandert niets aan de dienst. De klant leest: “Akkoord, wij passen het aan.” Dat doe je daarna zelf. ${CHANGE_BY_HAND}`}
                </p>

                <form action={decideShiftRequest} className="mt-3">
                  <input type="hidden" name="requestId" value={r.id} />
                  <textarea
                    name="decisionNotes"
                    rows={2}
                    placeholder={
                      r.kind === "cancel" && !tooLate
                        ? "Toelichting (de klant leest dit; annuleer je, dan ook de ingeplande chefs)"
                        : "Toelichting (de klant leest dit)"
                    }
                    className={`${fieldClass} placeholder-ink-500`}
                  />
                  <div className="mt-2 flex gap-2">
                    {tooLate ? null : (
                      <button
                        type="submit"
                        name="decision"
                        value="approved"
                        className="rounded-full bg-emerald-600 px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-emerald-700"
                      >
                        {r.kind === "cancel" ? "Dienst annuleren" : "Akkoord geven"}
                      </button>
                    )}
                    <button
                      type="submit"
                      name="decision"
                      value="rejected"
                      className="rounded-full border border-red-300 bg-white px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-red-700 hover:bg-red-50"
                    >
                      Afwijzen
                    </button>
                  </div>
                </form>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <PortalRequests rows={portalRows} />

      {/* Filters — hidden in per-klant drill-down mode (scoped to one client) */}
      {!scopedClient ? (
        <div className="mt-8 flex flex-wrap items-center gap-2">
          <FilterPill label="Alle types" active={kind === "all"} href={qs({ kind: "all", status })} />
          <FilterPill label="Chefs" active={kind === "chef"} href={qs({ kind: "chef", status })} />
          <FilterPill label="Klanten" active={kind === "client"} href={qs({ kind: "client", status })} />
          <span className="mx-2 h-4 w-px bg-ink-200" aria-hidden />
          {(["new", "triaged", "converted", "rejected", "cancelled_by_client", "all"] as FilterStatus[]).map((s) => (
            <FilterPill
              key={s}
              label={statusLabel(s)}
              active={status === s}
              href={qs({ kind, status: s })}
            />
          ))}
        </div>
      ) : null}

      {/* Empty state */}
      {rows.length === 0 ? (
        <div className="mt-10 rounded-lg border border-ink-200 bg-white p-10 text-center">
          <p className="font-serif text-xl text-ink-900">
            {status === "new"
              ? "Geen nieuwe aanmeldingen"
              : `Geen aanmeldingen met status "${statusLabel(status)}"`}
          </p>
          <p className="mt-2 text-sm text-ink-500">
            Wanneer Jotform webhooks aankomen verschijnen ze hier.
          </p>
        </div>
      ) : (
        <ul className="mt-8 space-y-3">
          {rows.map((r) => (
            <li key={`${r.kind}-${r.id}`}>
              <Link
                href={`/admin/business/inbox/${r.kind}/${r.id}`}
                className="block rounded-lg border border-ink-200 bg-white p-5 transition-shadow hover:shadow-md"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <KindBadge kind={r.kind} />
                      <h3 className="font-serif text-lg text-ink-900">
                        {r.title}
                      </h3>
                    </div>
                    <p className="mt-1 text-sm text-ink-700">{r.subtitle}</p>
                    <p className="mt-1 text-xs text-ink-500">{r.meta}</p>
                  </div>
                  <div className="flex flex-col items-end gap-2">
                    {r.quarantined ? (
                      <span className="rounded-full bg-red-100 px-2.5 py-1 font-ui text-[9px] font-medium uppercase tracking-wider text-red-700">
                        Review — gewiste persoon
                      </span>
                    ) : (
                      <StatusBadge status={r.status} />
                    )}
                    <span className="text-xs text-ink-500">
                      {formatDutchDateTime(r.createdAt, { dateStyle: "short" })}
                    </span>
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- */

function qs({ kind, status }: { kind: FilterKind; status: FilterStatus }) {
  const sp = new URLSearchParams();
  if (kind !== "all") sp.set("kind", kind);
  if (status !== "new") sp.set("status", status);
  const qs = sp.toString();
  return `/admin/business/inbox${qs ? `?${qs}` : ""}`;
}

function statusLabel(s: FilterStatus): string {
  return (
    {
      all: "Alle statussen",
      new: "Nieuw",
      triaged: "In behandeling",
      converted: "Geconverteerd",
      rejected: "Afgewezen",
      duplicate: "Dubbel",
      cancelled_by_client: "Ingetrokken door klant",
    } as const
  )[s];
}

function FilterPill({
  label,
  active,
  href,
}: {
  label: string;
  active: boolean;
  href: string;
}) {
  return (
    <Link
      href={href}
      className={`rounded-full px-3 py-1.5 font-ui text-[11px] font-medium uppercase tracking-[0.15em] transition-colors ${
        active
          ? "bg-burgundy text-white"
          : "bg-bg-gray text-ink-700 hover:bg-burgundy/10 hover:text-burgundy"
      }`}
    >
      {label}
    </Link>
  );
}

function KindBadge({ kind }: { kind: "chef" | "client" }) {
  return (
    <span
      className={`rounded-full px-2 py-0.5 font-ui text-[9px] font-medium uppercase tracking-wider ${
        kind === "chef"
          ? "bg-cream/40 text-burgundy"
          : "bg-burgundy/10 text-burgundy"
      }`}
    >
      {kind === "chef" ? "Chef" : "Klant"}
    </span>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "new"
      ? "bg-amber-100 text-amber-700"
      : status === "triaged"
        ? "bg-blue-100 text-blue-700"
        : status === "converted"
          ? "bg-emerald-100 text-emerald-700"
          : status === "rejected"
            ? "bg-red-100 text-red-700"
            : "bg-bg-gray text-ink-500";
  return (
    <span
      className={`rounded-full px-2.5 py-1 font-ui text-[9px] font-medium uppercase tracking-wider ${tone}`}
    >
      {statusLabel(status as FilterStatus)}
    </span>
  );
}
