import Link from "next/link";

import { logChefContactFromDashboard } from "@/app/(admin)/admin/business/_actions";
import { and, asc, desc, eq, ne } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clients, placements, shiftHours, shifts } from "@/lib/db/schema";
import { checkPlacements, officeVerdict } from "@/lib/domain/placement-guard";
import { formatDutchDateTime } from "@/lib/dutch-time";
import { formatShiftRole } from "@/lib/labels";
import { hasPermission, requireAuth } from "@/lib/permissions";
import { whatsAppLink } from "@/lib/phone";
import { LetOp, OverrideDeployabilityBlock } from "@/components/OverrideDeployabilityBlock";
import { confirmFromDashboard, approveHoursFromDashboard } from "@/app/(admin)/admin/business/_actions";
import { NotApprovedLine } from "./JustHappened";

/** The aggregate-count signals open a queue: list the items + a per-row in-place action. */
export type QueueKind = "accepted_unconfirmed" | "hours_to_approve" | "proposed_no_response";

const LIMIT = 25;

export async function QueueDrawer({ kind }: { kind: QueueKind }) {
  const session = await requireAuth();
  const mayPlan = await hasPermission(session, "shifts", "write");
  if (kind === "accepted_unconfirmed") return <AcceptedUnconfirmed mayPlan={mayPlan} />;
  if (kind === "hours_to_approve") return <HoursToApprove mayApprove={await hasPermission(session, "hours", "approve")} />;
  if (kind === "proposed_no_response") return <ProposedNoResponse mayPlan={mayPlan} />;
  return <p className="text-sm text-ink-700">Onbekende wachtrij.</p>;
}

/* ---- accepted, awaiting admin confirmation → Bevestig ---- */
async function AcceptedUnconfirmed({ mayPlan }: { mayPlan: boolean }) {
  const rows = await db
    .select({
      placementId: placements.id,
      shiftId: placements.shiftId,
      chefId: placements.chefId,
      chefName: chefs.fullName,
      companyName: clients.companyName,
      roleNeeded: shifts.roleNeeded,
      startsAt: shifts.startsAt,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .leftJoin(clients, eq(clients.id, shifts.clientId))
    .leftJoin(chefs, eq(chefs.id, placements.chefId))
    .where(and(eq(placements.status, "accepted"), ne(shifts.status, "cancelled")))
    .orderBy(asc(shifts.startsAt), asc(chefs.fullName), asc(placements.id))
    .limit(LIMIT);

  if (rows.length === 0) return <Empty>Niets meer te bevestigen — alles is rond.</Empty>;

  const found = mayPlan
    ? await checkPlacements(db, rows.map((r) => r.shiftId), rows.map((r) => r.chefId))
    : null;

  return (
    <Wrap
      intro={
        mayPlan
          ? "Chef zei ja — bevestig met de klant zodat de dienst rond is."
          : "Chef zei ja. Een collega die diensten mag plannen moet nog bevestigen."
      }
    >
      {rows.map((r) => {
        const sub = `${r.companyName ?? "Klant"} · ${formatShiftRole(r.roleNeeded)} · ${dateLabel(r.startsAt)}`;
        const { blockers, warnings, final } = officeVerdict(found?.get(r.shiftId)?.get(r.chefId) ?? [], null);
        if (blockers.length > 0) {
          return (
            <li key={r.placementId} className="rounded-lg border border-ink-200 bg-white p-3">
              <p className="truncate font-serif text-sm text-ink-900">{r.chefName ?? "Chef"}</p>
              <p className="truncate text-xs text-ink-500">{sub}</p>
              <LetOp warnings={warnings} />
              <div className="mt-2">
                <OverrideDeployabilityBlock
                  step="Bevestigen"
                  action={confirmFromDashboard}
                  hidden={{ placementId: r.placementId }}
                  blockers={blockers}
                  final={final}
                />
              </div>
            </li>
          );
        }
        return (
          <Row key={r.placementId} title={r.chefName ?? "Chef"} sub={sub} note={<LetOp warnings={warnings} />}>
            {mayPlan && (
              <form action={confirmFromDashboard}>
                <input type="hidden" name="placementId" value={r.placementId} />
                <Action>Bevestig</Action>
              </form>
            )}
          </Row>
        );
      })}
    </Wrap>
  );
}

/* ---- client-signed hours → Keur uren ---- */
async function HoursToApprove({ mayApprove }: { mayApprove: boolean }) {
  const rows = await db
    .select({
      hoursId: shiftHours.id,
      workedMinutes: shiftHours.workedMinutes,
      startedAt: shiftHours.startedAt,
      chefName: chefs.fullName,
      companyName: clients.companyName,
    })
    .from(shiftHours)
    .leftJoin(chefs, eq(chefs.id, shiftHours.chefId))
    .leftJoin(clients, eq(clients.id, shiftHours.clientId))
    .where(eq(shiftHours.status, "client_signed"))
    .orderBy(asc(shiftHours.startedAt), asc(shiftHours.id))
    .limit(LIMIT);

  if (rows.length === 0) return <Empty>Geen urenbriefjes te keuren.</Empty>;

  return (
    <Wrap
      intro={
        mayApprove
          ? "Klant heeft getekend — keur de uren zodat ze de loonadministratie in kunnen."
          : "Klant heeft getekend. Een collega die uren mag goedkeuren is aan zet."
      }
      note={
        <NotApprovedLine
          rows={rows.map((r) => ({
            id: r.hoursId,
            whose: `${r.chefName ?? "de chef"} bij ${r.companyName ?? "de klant"} (${dateLabel(r.startedAt)})`,
          }))}
        />
      }
    >
      {rows.map((r) => (
        <Row
          key={r.hoursId}
          title={r.chefName ?? "Chef"}
          sub={`${r.companyName ?? "Klant"} · ${hoursLabel(r.workedMinutes)} · ${dateLabel(r.startedAt)}`}
        >
          {mayApprove && (
            <form action={approveHoursFromDashboard}>
              <input type="hidden" name="hoursId" value={r.hoursId} />
              <Action>Keur uren</Action>
            </form>
          )}
        </Row>
      ))}
    </Wrap>
  );
}

/* ---- proposed, no chef response → Bekijk (contact/log lands in DASH-5) ---- */
async function ProposedNoResponse({ mayPlan }: { mayPlan: boolean }) {
  const rows = await db
    .select({
      id: placements.id,
      shiftId: placements.shiftId,
      chefId: placements.chefId,
      chefName: chefs.fullName,
      chefPhone: chefs.phone,
      chefEmail: chefs.email,
      companyName: clients.companyName,
      roleNeeded: shifts.roleNeeded,
      startsAt: shifts.startsAt,
      proposedAt: placements.proposedAt,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .leftJoin(clients, eq(clients.id, shifts.clientId))
    .leftJoin(chefs, eq(chefs.id, placements.chefId))
    .where(and(eq(placements.status, "proposed"), ne(shifts.status, "cancelled")))
    .orderBy(desc(placements.proposedAt), asc(placements.id))
    .limit(LIMIT);

  if (rows.length === 0) return <Empty>Geen openstaande voorstellen.</Empty>;

  return (
    <Wrap
      intro={
        mayPlan
          ? "Voorgesteld, nog geen reactie. Jaag na zonder de lade te verlaten — elke log telt mee in de contact-historie."
          : "Voorgesteld, nog geen reactie van de chef."
      }
    >
      {rows.map((r) => (
        <Row key={r.id} title={r.chefName ?? "Chef"} sub={`${r.companyName ?? "Klant"} · ${formatShiftRole(r.roleNeeded)} · ${dateLabel(r.startsAt)}`}>
          {/* DASH-PANIC: the chase loop, in-drawer — the same App/Mail/Log widgets the
              OpenShiftDrawer already ships, so all three non-responders can be chased
              without a navigation each. (The old intro promised this "in een volgende
              stap"; this is that step.) */}
          <span className="flex shrink-0 flex-wrap items-center gap-1.5">
            {r.chefPhone && (
              <a href={`tel:${r.chefPhone.replace(/[^+\d]/g, "")}`} className="rounded-full border border-ink-200 bg-white px-2.5 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-ink-700 hover:border-burgundy hover:text-burgundy">
                Bel
              </a>
            )}
            {whatsAppLink(r.chefPhone) && (
              <a
                href={whatsAppLink(r.chefPhone)!}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-full border border-ink-200 bg-white px-2.5 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-ink-700 hover:border-burgundy hover:text-burgundy"
              >
                App
              </a>
            )}
            {r.chefEmail && (
              <a
                href={`mailto:${r.chefEmail}`}
                className="rounded-full border border-ink-200 bg-white px-2.5 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-ink-700 hover:border-burgundy hover:text-burgundy"
              >
                Mail
              </a>
            )}
            {mayPlan && r.chefId && (
              <form action={logChefContactFromDashboard} className="flex items-center gap-1">
                <input type="hidden" name="shiftId" value={r.shiftId} />
                <input type="hidden" name="chefId" value={r.chefId} />
                <input type="hidden" name="channel" value="phone" />
                <select name="outcome" aria-label="Contactresultaat" className="rounded border border-ink-200 bg-white px-1.5 py-1 text-[10px] text-ink-700">
                  <option value="spoken">Gesproken</option>
                  <option value="no_answer">Geen gehoor</option>
                  <option value="callback_requested">Wil teruggebeld worden</option>
                  <option value="note_only">Notitie</option>
                </select>
                <button
                  type="submit"
                  className="rounded-full border border-burgundy/40 bg-white px-2.5 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-burgundy hover:bg-burgundy/5"
                >
                  Log
                </button>
              </form>
            )}
            {mayPlan && (
              <Link
                href={`/admin/business/shifts/${r.shiftId}`}
                className="rounded-full border border-burgundy/40 bg-white px-3.5 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.14em] text-burgundy hover:bg-burgundy/5"
              >
                Bekijk
              </Link>
            )}
          </span>
        </Row>
      ))}
    </Wrap>
  );
}

/* ---- presentational ---- */
function Wrap({ intro, note, children }: { intro: string; note?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      {note}
      <p className="text-xs text-ink-500">{intro}</p>
      <ul className="space-y-2">{children}</ul>
    </div>
  );
}
function Row({
  title,
  sub,
  note,
  children,
}: {
  title: string;
  sub: string;
  note?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <li className="flex items-center justify-between gap-3 rounded-lg border border-ink-200 bg-white p-3">
      <div className="min-w-0 flex-1">
        <p className="truncate font-serif text-sm text-ink-900">{title}</p>
        <p className="truncate text-xs text-ink-500">{sub}</p>
        {note}
      </div>
      {children}
    </li>
  );
}
function Action({ children }: { children: React.ReactNode }) {
  return (
    <button
      type="submit"
      className="shrink-0 rounded-full bg-burgundy px-3.5 py-1.5 font-ui text-[10px] font-medium uppercase tracking-[0.14em] text-white hover:bg-burgundy-900"
    >
      {children}
    </button>
  );
}
function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg bg-bg-gray px-3 py-4 text-sm text-ink-700">{children}</p>;
}

function dateLabel(d: Date | string): string {
  return formatDutchDateTime(d);
}
function hoursLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}u` : `${h}u${String(m).padStart(2, "0")}`;
}
