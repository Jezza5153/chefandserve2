/**
 * /admin/system/notifications — per-event routing config.
 *
 * Super_admin only. Each event row shows the saved recipients (comma-separated
 * input), who gets it now, enabled toggle, last updater. Saves write the table +
 * invalidate the 60s cache.
 */

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";

import { db } from "@/lib/db/client";
import { recordAuditFromRequest } from "@/lib/audit";
import { notificationRoutes, users } from "@/lib/db/schema";
import { formatDutchDay } from "@/lib/dutch-time";
import { isValidEmail } from "@/lib/forms/validation";
import {
  ALL_EVENTS,
  CANNOT_BE_OFF,
  EVENT_LABELS,
  FORM_ROUTES,
  invalidateCache,
  routeFor,
  whoByDefault,
  type NotificationEvent,
} from "@/lib/notifications";
import { requirePermission } from "@/lib/permissions";

export const metadata = { title: "Notifications", robots: { index: false } };
export const dynamic = "force-dynamic";

async function saveRoute(formData: FormData) {
  "use server";
  const session = await requirePermission("notifications", "routes");
  const event = String(formData.get("event") ?? "");
  const recipientsRaw = String(formData.get("recipients") ?? "");
  const enabled = formData.get("enabled") === "on";

  const isTypedEvent = (ALL_EVENTS as readonly string[]).includes(event);
  const isFormRoute = FORM_ROUTES.some((f) => f.key === event);
  if (!isTypedEvent && !isFormRoute) {
    redirect("/admin/system/notifications?error=bad-event");
  }

  // Parse + normalize: split on comma/whitespace, lowercase, dedupe, validate.
  const recipients = Array.from(
    new Set(
      recipientsRaw
        .split(/[,\s]+/)
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length > 0),
    ),
  );
  for (const r of recipients) {
    if (!isValidEmail(r)) {
      redirect(
        `/admin/system/notifications?error=bad-email&event=${event}`,
      );
    }
  }

  // Read prior state for audit "before"
  const [prior] = await db
    .select()
    .from(notificationRoutes)
    .where(eq(notificationRoutes.event, event))
    .limit(1);

  await db
    .insert(notificationRoutes)
    .values({
      event,
      recipients,
      enabled,
      updatedBy: session.user.id,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: notificationRoutes.event,
      set: {
        recipients,
        enabled,
        updatedBy: session.user.id,
        updatedAt: new Date(),
      },
    });

  await recordAuditFromRequest({
    userId: session.user.id,
    action: "notification.route_updated",
    resource: "notification_routes",
    resourceId: event,
    before: prior ? { recipients: prior.recipients, enabled: prior.enabled } : null,
    after: { recipients, enabled },
  });

  if (isTypedEvent) invalidateCache(event as NotificationEvent);
  redirect(`/admin/system/notifications?saved=${event}`);
}

const labelOf = (key: string) =>
  FORM_ROUTES.find((f) => f.key === key)?.label ?? EVENT_LABELS[key as NotificationEvent] ?? "deze route";

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; error?: string; event?: string }>;
}) {
  await requirePermission("notifications", "routes");
  const params = await searchParams;

  const rows = await Promise.all(
    ALL_EVENTS.map(async (event) => {
      const r = await routeFor(event);
      return { event, ...r };
    }),
  );

  // Last-updater email lookup for display
  const dbRows = await db
    .select({
      event: notificationRoutes.event,
      recipients: notificationRoutes.recipients,
      updatedAt: notificationRoutes.updatedAt,
      updatedByEmail: users.email,
    })
    .from(notificationRoutes)
    .leftJoin(users, eq(users.id, notificationRoutes.updatedBy));
  const meta = new Map(
    dbRows.map((r) => [
      r.event,
      { recipients: r.recipients, updatedAt: r.updatedAt, email: r.updatedByEmail },
    ]),
  );

  // Per-form override routes (PR-K2-8) — look up notification_routes by form key.
  const formRouteRows = await Promise.all(
    FORM_ROUTES.map(async (f) => {
      const [row] = await db
        .select({
          recipients: notificationRoutes.recipients,
          enabled: notificationRoutes.enabled,
        })
        .from(notificationRoutes)
        .where(eq(notificationRoutes.event, f.key))
        .limit(1);
      return {
        ...f,
        recipients: row?.recipients ?? [],
        enabled: row?.enabled ?? true,
        hasRow: Boolean(row),
      };
    }),
  );

  return (
    <div className="mx-auto max-w-4xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        System · notifications
      </p>
      <h1 className="mt-3 font-serif text-4xl text-ink-900 md:text-5xl">
        Notificatie-routes
      </h1>
      <p className="mt-4 max-w-2xl text-sm leading-relaxed text-ink-700 md:text-base">
        Hier staat per gebeurtenis wie op kantoor het hoort. Leeg = de mensen die
        eronder staan, meestal alle actieve eigenaren. Uit = niemand. Een wijziging
        werkt binnen 60 seconden.
      </p>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-700">
        Een bericht in de app kan alleen naar iemand met een account. Heeft niemand in
        de lijst een account, dan krijgen de eigenaren het. En een nieuwe aanmelding of
        aanvraag die niet per mail weg kan, ook als de mail uit staat, melden we altijd
        in de app aan de eigenaren.
      </p>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-700">
        Iedereen kan een bericht voor zichzelf uitzetten, bij Mijn instellingen.
        Diegene staat dan niet bij 'Krijgt het nu', ook niet als je hem of haar hier koos.
        Heeft niemand in de lijst het nog aan staan, dan krijgen de eigenaren het. Hebben
        ook die het allemaal uitgezet, dan krijgen ze het toch: er is altijd iemand die het
        hoort. Dit kan niemand voor zichzelf uitzetten:{" "}
        {ALL_EVENTS.filter((event) => CANNOT_BE_OFF[event]).map((event) => EVENT_LABELS[event]).join(" · ")}.
      </p>

      {params.saved ? (
        <p className="mt-6 rounded border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
          ✓ Opgeslagen voor <strong>{labelOf(params.saved)}</strong>.
        </p>
      ) : null}
      {params.error === "bad-email" ? (
        <p className="mt-6 rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          Een van de e-mailadressen is niet geldig. Gebruik komma of spatie
          tussen meerdere adressen.
        </p>
      ) : null}

      <div className="mt-10 space-y-4">
        {rows.map((r) => {
          const m = meta.get(r.event);
          return (
            <form
              key={r.event}
              action={saveRoute}
              className="rounded-lg border border-ink-200 bg-white p-5"
            >
              <input type="hidden" name="event" value={r.event} />

              <div className="flex items-baseline justify-between gap-4">
                <div>
                  <h2 className="font-serif text-lg text-ink-900">
                    {EVENT_LABELS[r.event]}
                  </h2>
                  <p className="mt-0.5 font-mono text-[10px] uppercase tracking-wider text-ink-500">
                    {r.event}
                  </p>
                </div>
                {m ? (
                  <p className="text-[11px] text-ink-500">
                    Laatst bewerkt {formatDutchDay(m.updatedAt, {})}
                    {m.email ? ` door ${m.email}` : ""}
                  </p>
                ) : (
                  <span className="rounded-full bg-bg-gray px-2 py-0.5 text-[9px] font-medium uppercase tracking-wider text-ink-500">
                    Nog niet ingesteld
                  </span>
                )}
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                <label>
                  <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
                    Ontvangers
                  </span>
                  <input
                    type="text"
                    name="recipients"
                    defaultValue={m?.recipients.join(", ")}
                    placeholder={`leeg = ${whoByDefault(r.event)}`}
                    className="w-full rounded border border-ink-200 bg-white px-3 py-2 font-mono text-xs text-ink-900 placeholder-ink-500 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
                  />
                </label>
                <label className="flex items-center gap-2 text-xs text-ink-700">
                  <input
                    type="checkbox"
                    name="enabled"
                    defaultChecked={r.enabled}
                    className="size-4 rounded border-ink-200 text-burgundy focus:ring-burgundy"
                  />
                  Aan
                </label>
              </div>

              <div className="mt-4 flex items-center justify-between">
                <p className="text-xs text-ink-500">
                  {r.enabled && r.recipients.length > 0
                    ? `Krijgt het nu: ${r.recipients.join(", ")}.`
                    : "Nu krijgt niemand dit."}{" "}
                  Komma of spatie als scheiding tussen adressen.
                </p>
                <button
                  type="submit"
                  className="rounded-full bg-burgundy px-5 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-white transition-colors hover:bg-burgundy-900"
                >
                  Opslaan
                </button>
              </div>
            </form>
          );
        })}
      </div>

      <h2 className="mt-12 font-serif text-2xl text-ink-900">Per formulier</h2>
      <p className="mt-2 max-w-2xl text-sm text-ink-700">
        Alleen nodig als een formulier naar iemand anders moet. Leeg = dezelfde mensen
        als bij de gebeurtenis hierboven. Uit = geen mail over dit formulier.
      </p>
      <div className="mt-4 space-y-4">
        {formRouteRows.map((f) => (
          <form
            key={f.key}
            action={saveRoute}
            className="rounded-lg border border-ink-200 bg-white p-5"
          >
            <input type="hidden" name="event" value={f.key} />
            <div className="flex items-baseline justify-between gap-4">
              <div>
                <h3 className="font-serif text-lg text-ink-900">{f.label}</h3>
                <p className="mt-0.5 font-mono text-[10px] uppercase tracking-wider text-ink-500">
                  {f.key}
                </p>
              </div>
              {!f.hasRow ? (
                <span className="rounded-full bg-bg-gray px-2 py-0.5 text-[9px] font-medium uppercase tracking-wider text-ink-500">
                  Volgt: {EVENT_LABELS[f.fallback]}
                </span>
              ) : null}
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
              <label>
                <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">
                  Ontvangers
                </span>
                <input
                  type="text"
                  name="recipients"
                  defaultValue={f.recipients.join(", ")}
                  placeholder="leeg = zoals hierboven ingesteld"
                  className="w-full rounded border border-ink-200 bg-white px-3 py-2 font-mono text-xs text-ink-900 placeholder-ink-500 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-ink-700">
                <input
                  type="checkbox"
                  name="enabled"
                  defaultChecked={f.enabled}
                  className="size-4 rounded border-ink-200 text-burgundy focus:ring-burgundy"
                />
                Aan
              </label>
            </div>
            <div className="mt-4 flex items-center justify-end">
              <button
                type="submit"
                className="rounded-full bg-burgundy px-5 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-white transition-colors hover:bg-burgundy-900"
              >
                Opslaan
              </button>
            </div>
          </form>
        ))}
      </div>
    </div>
  );
}
