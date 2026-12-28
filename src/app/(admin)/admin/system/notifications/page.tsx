/**
 * /admin/system/notifications — per-event routing config.
 *
 * Super_admin only. Each event row shows the saved recipients (comma-separated
 * input), who gets it now, enabled toggle, last updater. A save writes only what was
 * changed on that row, so what a colleague saved in the meantime stays.
 */

import { eq, or } from "drizzle-orm";
import { redirect } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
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
import { alsoChanged, refusedBecause } from "@/lib/settings-form";
import { changedFields } from "@/lib/typed-fields";

import { AnswerNote } from "../../business/AnswerNote";

export const metadata = { title: "Notifications", robots: { index: false } };
export const dynamic = "force-dynamic";

const PAGE = "/admin/system/notifications";

/** What can be set on one row. Nothing saved yet: `UNSET`. */
type Route = { recipients: string[]; enabled: boolean };
const UNSET: Route = { recipients: [], enabled: true };
const LABELS: Record<keyof Route, string> = { recipients: "Ontvangers", enabled: "Aan of uit" };

/** Split on comma or whitespace, in small letters, each once. */
const addressesIn = (text: string) => [...new Set(text.toLowerCase().split(/[,\s]+/).filter(Boolean))];
const inWords = (value: string[] | boolean) =>
  typeof value === "boolean" ? (value ? "aan" : "uit") : value.join(", ") || "leeg";

const routeColumns = { recipients: notificationRoutes.recipients, enabled: notificationRoutes.enabled };
async function savedRoute(event: string): Promise<Route> {
  const [row] = await db.select(routeColumns).from(notificationRoutes).where(eq(notificationRoutes.event, event)).limit(1);
  return row ?? UNSET;
}

/** `shown` is the row as this page showed it. */
async function saveRoute(shown: Route, _previous: string | null, formData: FormData): Promise<string> {
  "use server";
  const session = await requirePermission("notifications", "routes");
  const event = String(formData.get("event") ?? "");
  const isTypedEvent = (ALL_EVENTS as readonly string[]).includes(event);
  if (!isTypedEvent && !FORM_ROUTES.some((f) => f.key === event)) {
    return "Er is niets opgeslagen: deze regel bestaat niet. Laad de pagina opnieuw.";
  }
  const recipients = addressesIn(String(formData.get("recipients") ?? ""));
  const wrong = recipients.filter((address) => !isValidEmail(address));
  if (wrong.length > 0) {
    return `Er is niets opgeslagen. Dit is geen e-mailadres: ${wrong.join(", ")}. Gebruik een komma of spatie tussen adressen.`;
  }

  const opened: Route = { ...shown, recipients: addressesIn(shown.recipients.join(" ")) };
  const mine: Partial<Route> = changedFields({ recipients, enabled: formData.get("enabled") === "on" }, opened);
  const saves = Object.keys(mine).length > 0;
  if (saves) {
    const stamp = { updatedBy: session.user.id, updatedAt: new Date() };
    // In one statement: whoever is second does not save over a list that he has not seen. A switch has
    // only two sides, so there both want the same.
    const [row] = await db
      .insert(notificationRoutes)
      .values({ event, ...UNSET, ...mine, ...stamp })
      .onConflictDoUpdate({
        target: notificationRoutes.event,
        set: { ...mine, ...stamp },
        setWhere: mine.recipients && or(eq(notificationRoutes.recipients, shown.recipients), eq(notificationRoutes.recipients, recipients)),
      })
      .returning({ event: notificationRoutes.event });
    if (!row) {
      const { recipients: now } = await savedRoute(event);
      return refusedBecause([`${LABELS.recipients} (was ${inWords(shown.recipients)}, nu ${inWords(now)})`]);
    }
    await recordAuditFromRequest({
      userId: session.user.id,
      action: "notification.route_updated",
      resource: "notification_routes",
      resourceId: event,
      before: Object.fromEntries(Object.keys(mine).map((field) => [field, shown[field as keyof Route]])),
      after: mine,
    });
    if (isTypedEvent) invalidateCache(event as NotificationEvent);
  }
  const others = Object.keys(changedFields(await savedRoute(event), opened)).filter((field) => !(field in mine));
  redirect(`${PAGE}?${saves ? "saved" : "same"}=${event}${others.length > 0 ? `&ook=${others.join(",")}` : ""}`);
}

const labelOf = (key: string) =>
  FORM_ROUTES.find((f) => f.key === key)?.label ?? EVENT_LABELS[key as NotificationEvent] ?? "deze route";

/** Who hears it apart from the list on the row, also when that is off. Follows the code that sends: change it along with that. */
const ALSO: Partial<Record<NotificationEvent, string>> = {
  shift_alert:
    "Zegt een chef ja of nee op een dienst, of zegt hij af? Dan horen de mensen die mogen plannen het, ook als dit uit staat.",
  inbound_message: "Mogen er mensen bij de mailbox waar de mail aankomt? Dan horen zij het, ook als dit uit staat.",
};
/** What still happens when the row is off. */
const WHEN_OFF: Partial<Record<NotificationEvent, string>> = {
  chef_submission_received:
    "Een nieuwe aanmelding melden we dan in de app aan de eigenaren. Een formulier met eigen ontvangers, onderaan deze pagina, mailt die nog wel. Zegt een chef een dienst af, dan horen de mensen die mogen plannen dat in de app.",
  client_submission_received:
    "Een nieuwe aanvraag of een nieuw bericht melden we dan in de app aan de eigenaren. Een formulier met eigen ontvangers, onderaan deze pagina, mailt die nog wel.",
  client_portal_request: "Vraagt een klant personeel aan, dan melden we dat in de app aan de eigenaren.",
  privacy_request:
    "Een nieuw privacyverzoek, en iemand die zich opnieuw meldt nadat de gegevens zijn gewist, melden we dan in de app aan de eigenaren en super admins.",
  error_critical:
    "Alleen als de database niet meer antwoordt, kan er nog een mail gaan naar het vaste adres van de beheerder.",
};

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; same?: string; ook?: string }>;
}) {
  await requirePermission("notifications", "routes");
  const params = await searchParams;
  // Another server may have saved something since this one last looked.
  invalidateCache();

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
      ...routeColumns,
      updatedAt: notificationRoutes.updatedAt,
      updatedByEmail: users.email,
    })
    .from(notificationRoutes)
    .leftJoin(users, eq(users.id, notificationRoutes.updatedBy));
  const meta = new Map(
    dbRows.map((r) => [
      r.event,
      { route: { recipients: r.recipients, enabled: r.enabled }, updatedAt: r.updatedAt, email: r.updatedByEmail },
    ]),
  );

  const event = params.saved ?? params.same;
  const now = (event && meta.get(event)?.route) || UNSET;
  // Changed by somebody else in the meantime: the address names the fields, the values are those of now.
  const others = String(params.ook ?? "").split(",").flatMap((field) =>
    field === "recipients" || field === "enabled" ? [`${LABELS[field]} (nu ${inWords(now[field])})`] : [],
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
        eronder staan, meestal alle actieve eigenaren. Uit = er gaat niets naar deze
        mensen. Hoort iemand het dan toch nog, dan staat dat erbij. Een wijziging werkt
        binnen 60 seconden.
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

      <AnswerNote
        answer={
          event
            ? {
                tone: others.length > 0 ? "attention" : "done",
                text: params.saved
                  ? `Opgeslagen voor "${labelOf(event)}".`
                  : `Er is niets gewijzigd voor "${labelOf(event)}": zo stond het al.`,
              }
            : null
        }
        more={others.length > 0 ? alsoChanged(others) : null}
      />

      <div className="mt-10 space-y-4">
        {rows.map((r) => {
          const m = meta.get(r.event);
          const shown = m?.route ?? UNSET;
          return (
            <AnswerForm
              // Fresh after every save: a field that still held an older value would put it back the next time.
              key={`${r.event} ${JSON.stringify(shown)}`}
              action={saveRoute.bind(null, shown)}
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
                    defaultValue={shown.recipients.join(", ")}
                    placeholder={`leeg = ${whoByDefault(r.event)}`}
                    className="w-full rounded border border-ink-200 bg-white px-3 py-2 font-mono text-xs text-ink-900 placeholder-ink-500 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
                  />
                </label>
                <label className="flex items-center gap-2 text-xs text-ink-700">
                  <input
                    type="checkbox"
                    name="enabled"
                    defaultChecked={shown.enabled}
                    className="size-4 rounded border-ink-200 text-burgundy focus:ring-burgundy"
                  />
                  Aan
                </label>
              </div>

              <div className="mt-4 flex items-center justify-between">
                <p className="text-xs text-ink-500">
                  {r.enabled && r.recipients.length > 0
                    ? `Krijgt het nu: ${r.recipients.join(", ")}.`
                    : r.enabled
                      ? "Er is nu niemand die dit krijgt."
                      : ALSO[r.event] || WHEN_OFF[r.event]
                        ? `Staat uit. ${WHEN_OFF[r.event] ?? ""}`
                        : "Nu krijgt niemand dit."}{" "}
                  {ALSO[r.event]} Komma of spatie als scheiding tussen adressen.
                </p>
                <button
                  type="submit"
                  className="rounded-full bg-burgundy px-5 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-white transition-colors hover:bg-burgundy-900"
                >
                  Opslaan
                </button>
              </div>
            </AnswerForm>
          );
        })}
      </div>

      <h2 className="mt-12 font-serif text-2xl text-ink-900">Per formulier</h2>
      <p className="mt-2 max-w-2xl text-sm text-ink-700">
        Alleen nodig als een formulier naar iemand anders moet. Leeg = dezelfde mensen
        als bij de gebeurtenis hierboven. Uit = geen mail naar kantoor over dit formulier:
        de eigenaren krijgen dan een melding in de app.
      </p>
      <div className="mt-4 space-y-4">
        {FORM_ROUTES.map((f) => ({ ...f, shown: meta.get(f.key)?.route ?? UNSET })).map((f) => (
          <AnswerForm
            key={`${f.key} ${JSON.stringify(f.shown)}`}
            action={saveRoute.bind(null, f.shown)}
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
              {!meta.has(f.key) ? (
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
                  defaultValue={f.shown.recipients.join(", ")}
                  placeholder="leeg = zoals hierboven ingesteld"
                  className="w-full rounded border border-ink-200 bg-white px-3 py-2 font-mono text-xs text-ink-900 placeholder-ink-500 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-ink-700">
                <input
                  type="checkbox"
                  name="enabled"
                  defaultChecked={f.shown.enabled}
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
          </AnswerForm>
        ))}
      </div>
    </div>
  );
}
