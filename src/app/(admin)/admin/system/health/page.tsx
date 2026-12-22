/**
 * System health page — super_admin only.
 *
 * One line per part: does it work, when did it last work, and what to do if not.
 * The truth comes from `getSystemHealth()`; the alarm mail uses the same.
 */
import { PART_STATE_NL } from "@/lib/domain/system-intel";
import { env, isProduction } from "@/lib/env";
import { getSystemHealth, type HealthPart, type PartState } from "@/lib/integrations/health-report";
import { requirePermission } from "@/lib/permissions";

export const metadata = { title: "Systeemstatus" };
export const dynamic = "force-dynamic";

const DOT: Record<PartState, string> = {
  ok: "bg-emerald-500",
  late: "bg-amber-400",
  broken: "bg-red-500",
  never: "bg-amber-400",
  off: "bg-ink-200",
};
const BADGE: Record<PartState, string> = {
  ok: "bg-emerald-100 text-emerald-700",
  late: "bg-amber-100 text-amber-800",
  broken: "bg-red-100 text-red-700",
  never: "bg-amber-100 text-amber-800",
  off: "bg-bg-gray text-ink-700",
};

export default async function HealthPage() {
  await requirePermission("health", "read");
  const parts = await getSystemHealth();
  const isJob = (p: HealthPart) => p.key.startsWith("job:");
  const broken = parts.filter((p) => p.alarm || p.state === "broken" || p.state === "late").length;
  const waiting = parts.filter((p) => p.state === "never" && !p.alarm).length;

  return (
    <div className="mx-auto max-w-4xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Systeemstatus</p>
      <h1 className="mt-3 font-serif text-4xl text-ink-900 md:text-5xl">
        {broken > 0
          ? `${broken} ${broken === 1 ? "onderdeel heeft" : "onderdelen hebben"} aandacht nodig.`
          : waiting > 0
            ? "Niets stuk, maar nog niet alles is bewezen."
            : "Alles wat aanstaat werkt."}
      </h1>
      <p className="mt-4 text-sm leading-relaxed text-ink-700 md:text-base">
        Omgeving: <code className="rounded bg-bg-gray px-1.5 py-0.5 text-xs">{env.VERCEL_ENV}</code>
        {isProduction && (
          <span className="ml-2 rounded-full bg-burgundy/10 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-burgundy">
            Productie
          </span>
        )}
        <br />
        {process.env.HEALTH_ALERTS_ENABLED === "true"
          ? "Is er iets stuk, dan krijgt de beheerder een mail en een melding."
          : "Je krijgt nu geen bericht als er iets stukgaat. Zet daarvoor HEALTH_ALERTS_ENABLED op true op Vercel."}
      </p>

      <PartList title="Onderdelen" parts={parts.filter((p) => !isJob(p))} />
      <PartList title="Achtergrondtaken" parts={parts.filter(isJob)} />

      <p className="mt-10 text-xs text-ink-500">
        Voor een bewaker van buiten: <code className="rounded bg-bg-gray px-1.5 py-0.5">GET /api/health</code> — 200 als
        de database werkt, 503 als die weg is.
      </p>
    </div>
  );
}

function PartList({ title, parts }: { title: string; parts: HealthPart[] }) {
  return (
    <section className="mt-10">
      <h2 className="font-serif text-2xl text-ink-900">{title}</h2>
      {parts.length === 0 && (
        <p className="mt-3 text-sm text-ink-700">
          Er is nog geen taak bekend. Die lijst verschijnt zodra de achtergronddienst op Railway is gestart.
        </p>
      )}
      <ul className="mt-4 space-y-3">
        {parts.map((p) => (
          <li key={p.key} className="flex items-start gap-4 rounded-lg border border-ink-200 bg-white p-5">
            <span className={`mt-1.5 inline-block size-2.5 shrink-0 rounded-full ${DOT[p.state]}`} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="font-ui text-sm font-medium text-ink-900">{p.label}</p>
              <p className="mt-0.5 break-words text-xs text-ink-700">{p.detail}</p>
              <p className="mt-0.5 text-xs text-ink-500">
                {p.lastOkAt ? `Laatste keer goed: ${fmtDateTime(p.lastOkAt)}` : "Nog geen keer goed gegaan"}
              </p>
              {p.todo && p.state !== "ok" && (
                <p className="mt-2 break-words rounded bg-bg-gray px-3 py-2 text-xs text-ink-900">
                  <strong>Wat te doen: </strong>
                  {p.todo}
                </p>
              )}
            </div>
            <span
              className={`shrink-0 rounded-full px-2.5 py-1 font-ui text-[9px] font-medium uppercase tracking-wider ${BADGE[p.state]}`}
            >
              {PART_STATE_NL[p.state]}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function fmtDateTime(d: Date): string {
  return d.toLocaleString("nl-NL", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Amsterdam",
  });
}
