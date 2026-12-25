/**
 * /client/hours — every hour that waits for a signature, the newest first. Signing itself is on
 * `/client/shifts/<shiftId>/hours`. Only there with CLIENT_PORTAL_NEW_ENABLED on.
 */
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { btnClass } from "@/components/forms/Fields";
import { clientIdOf, hoursToSign } from "@/lib/domain/client-shifts";
import { formatDutchDay, formatDutchRange } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { formatWorkedMinutes } from "@/lib/hours-labels";
import { requireAuth } from "@/lib/permissions";

export const metadata = { title: "Uren tekenen" };
export const dynamic = "force-dynamic";

export default async function ClientHoursToSignPage() {
  if (env.CLIENT_PORTAL_NEW_ENABLED !== "true") notFound();
  const session = await requireAuth("/client/hours");
  const clientId = await clientIdOf(session.user.id);
  if (!clientId) redirect("/client");
  const rows = [...(await hoursToSign(clientId))].reverse();

  return (
    <div>
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Uren</p>
      <h1 className="mt-2 font-serif text-2xl text-ink-900 md:text-4xl">Uren tekenen</h1>
      {rows.length === 0 ? (
        <p className="mt-6 rounded-lg border border-emerald-200 bg-emerald-50 p-5 text-sm text-emerald-800">
          Er wachten geen uren op je. Zodra een chef uren invult, krijg je bericht en staan ze hier.
        </p>
      ) : (
        <>
          <p className="mt-2 text-sm text-ink-700">
            {rows.length === 1 ? "1 uurbriefje wacht" : `${rows.length} uurbriefjes wachten`} op je akkoord. Kijk de uren na
            en teken, of zeg wat er niet klopt.
          </p>
          <ul className="mt-6 space-y-3">
            {rows.map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-lg border border-ink-200 bg-white p-4"
              >
                <div className="min-w-0 break-words">
                  <p className="font-serif text-lg text-ink-900">{row.chefName}</p>
                  <p className="mt-1 text-sm text-ink-700">{formatDutchRange(row.startedAt, row.endedAt)}</p>
                  <p className="text-sm text-ink-700">{formatWorkedMinutes(row.workedMinutes)} gewerkt</p>
                </div>
                <Link
                  href={`/client/shifts/${row.shiftId}/hours`}
                  aria-label={`Bekijk en teken de uren van ${row.chefName}, ${formatDutchDay(row.shiftStart)}`}
                  className={`${btnClass} inline-flex min-h-11 items-center`}
                >
                  Bekijk en teken
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
