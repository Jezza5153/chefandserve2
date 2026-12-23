/**
 * /admin/account/instellingen — per-employee settings hub (Cockpit PR-1.7).
 *
 * Every internal user fine-tunes the cockpit to what THEY need. V1 sections:
 *   - Rooster: critical lead-time (uren), default view, next-action wording
 *     (feeds src/lib/roster-format via user-settings → zero code change).
 *   - Meldingen: what this person hears now, and a switch for each (notification_prefs).
 * Generic backing store (user_settings.prefs jsonb) so new sections need no migration.
 */

import { redirect } from "next/navigation";

import { isImpersonating } from "@/lib/domain/impersonation";
import { viewerInboxFilter } from "@/lib/domain/inboxes";
import { getRosterSettings, saveRosterSettings, type StoredRosterSettings } from "@/lib/domain/user-settings";
import { setPrefs } from "@/lib/integrations/prefs";
import { DEFAULT_ROSTER_SETTINGS } from "@/lib/roster-format";
import { CANNOT_BE_OFF, EVENT_LABELS, eventsOf, type NotificationEvent } from "@/lib/notifications";
import { computeEffectivePermissionSet, requirePermission } from "@/lib/permissions";
import { answerUrl, PORTAL_ANSWERS, shownAnswer, type Answer } from "@/lib/portal-answers";

import { AnswerNote } from "../../business/AnswerNote";

export const metadata = { title: "Instellingen" };
export const dynamic = "force-dynamic";

const PAGE = "/admin/account/instellingen";
const ANSWERS = {
  rooster: { tone: "done", text: "Rooster-instellingen opgeslagen." },
  meldingen: { tone: "done", text: "Meldingen opgeslagen. Dit geldt vanaf het volgende bericht." },
  viewing_as: PORTAL_ANSWERS.viewing_as,
} as const satisfies Record<string, Answer>;

const inputCls =
  "w-full rounded border border-ink-200 bg-white px-3 py-2 text-sm text-ink-900 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy";
const labelCls = "mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy";

/** Roster next-action labels, with a human description of when each fires. */
const LABEL_FIELDS: { key: keyof typeof DEFAULT_ROSTER_SETTINGS.labels; when: string }[] = [
  { key: "findChef", when: "Nog niemand voorgesteld" },
  { key: "awaitReply", when: "Voorgesteld, wacht op chef" },
  { key: "confirm", when: "Geaccepteerd, nog bevestigen" },
  { key: "topUp", when: "Deels bezet" },
  { key: "full", when: "Volledig bezet" },
  { key: "checkData", when: "Gegevens onvolledig" },
  { key: "done", when: "Afgerond" },
  { key: "cancelled", when: "Geannuleerd" },
];

/** What some people hear without being on the list of the event, and which switch that is behind. */
const ALSO: Partial<Record<NotificationEvent, string>> = {
  shift_alert: "een chef zegt ja of nee op een dienst, of zegt af",
  inbound_message: "mail aan een mailbox waar je bij mag",
};

async function alsoGets(userId: string, roleKeys: string[]): Promise<NotificationEvent[]> {
  const [rights, inbox] = await Promise.all([
    computeEffectivePermissionSet(userId, roleKeys),
    viewerInboxFilter(userId, { superAdmin: false, owner: false }),
  ]);
  return [
    ...(rights.has("shifts.write") ? (["shift_alert"] as const) : []),
    ...(!inbox.all && inbox.addresses.length > 0 ? (["inbound_message"] as const) : []),
  ];
}

export default async function InstellingenPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; err?: string }>;
}) {
  const session = await requirePermission("account", "settings");
  const sp = await searchParams;
  const userId = session.user.id;
  const also = await alsoGets(userId, session.user.roles);
  const [roster, events] = await Promise.all([getRosterSettings(userId), eventsOf(userId)]);
  const mine = events.filter((e) => e.listed || e.forms.length > 0 || also.includes(e.event));
  const notMine = events.filter((e) => !e.listed && e.forms.length === 0);
  const switches = mine.filter((e) => !CANNOT_BE_OFF[e.event]).map(({ event, on }) => ({ event, on }));

  async function saveRoster(formData: FormData) {
    "use server";
    const s = await requirePermission("account", "settings");
    const criticalHours = Math.max(1, Math.min(336, Number(formData.get("criticalHours")) || 24));
    const defaultView = formData.get("defaultView") === "month" ? "month" : "week";
    // Only store labels that differ from the default (so "reset" = clear the field).
    const labels: Partial<typeof DEFAULT_ROSTER_SETTINGS.labels> = {};
    for (const { key } of LABEL_FIELDS) {
      const v = String(formData.get(`label_${key}`) ?? "").trim();
      if (v && v !== DEFAULT_ROSTER_SETTINGS.labels[key]) labels[key] = v;
    }
    const patch: StoredRosterSettings = { criticalHours, defaultView, labels };
    await saveRosterSettings({ userId: s.user.id, patch });
    redirect(answerUrl(PAGE, ANSWERS, "rooster"));
  }

  async function saveMeldingen(formData: FormData) {
    "use server";
    const s = await requirePermission("account", "settings");
    if (await isImpersonating()) redirect(answerUrl(PAGE, ANSWERS, "viewing_as"));
    // Only what was changed on this page as it was opened: another tab may have saved the rest since.
    const changed = switches.filter(({ event, on }) => formData.has(`ev_${event}`) !== on);
    if (changed.length > 0) {
      await setPrefs(s.user.id, Object.fromEntries(changed.map(({ event, on }) => [event, !on])));
    }
    redirect(answerUrl(PAGE, ANSWERS, "meldingen"));
  }

  return (
    <div className="mx-auto max-w-2xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Mijn account</p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900">Instellingen</h1>
      <p className="mt-2 text-sm text-ink-500">
        Stem de cockpit af op hoe jíj werkt. Deze instellingen gelden alleen voor jouw account.
      </p>

      <AnswerNote answer={shownAnswer(ANSWERS, sp)} />

      {/* ───── Rooster ───── */}
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
        <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Rooster</h2>
        <form action={saveRoster} className="mt-3 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className={labelCls}>Kritiek vanaf (uren vóór aanvang)</span>
              <input type="number" name="criticalHours" min={1} max={336} defaultValue={roster.criticalHours} className={inputCls} />
              <span className="mt-1 block text-[11px] text-ink-500">
                Onderbezette diensten binnen dit aantal uur kleuren <strong>Kritiek</strong> (rood).
              </span>
            </label>
            <label className="block">
              <span className={labelCls}>Standaard weergave</span>
              <select name="defaultView" defaultValue={roster.defaultView} className={inputCls}>
                <option value="week">Week</option>
                <option value="month">Maand</option>
              </select>
            </label>
          </div>

          <details className="rounded border border-ink-200 p-3">
            <summary className="cursor-pointer font-ui text-[11px] uppercase tracking-[0.18em] text-ink-700">
              Geavanceerd · actie-teksten op de roosterkaart
            </summary>
            <p className="mt-2 text-[11px] text-ink-500">Leeg laten = standaardtekst gebruiken.</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {LABEL_FIELDS.map(({ key, when }) => (
                <label key={key} className="block">
                  <span className="mb-1 block text-[11px] text-ink-500">{when}</span>
                  <input type="text" name={`label_${key}`} defaultValue={roster.labels[key]} className={inputCls} />
                </label>
              ))}
            </div>
          </details>

          <button type="submit" className="rounded-full bg-burgundy px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900">
            Rooster opslaan
          </button>
        </form>
      </section>

      {/* ───── Meldingen ───── */}
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
        <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Meldingen</h2>
        <p className="mt-1 text-xs text-ink-500">
          Deze berichten gaan naar jou, per mail of in de app. Zet uit wat je niet wilt horen. Zet iedereen hetzelfde
          uit, dan krijgen de eigenaren het toch: er is altijd iemand die het hoort.
        </p>
        <form action={saveMeldingen} className="mt-3 space-y-2">
          {mine.map(({ event, listed, forms, on, evenWhenOff }) => {
            const fixed = CANNOT_BE_OFF[event];
            // Who gets only a part of it reads that part: the rest is under "Dit krijg je niet".
            const what = listed ? EVENT_LABELS[event] : forms.join(" · ") || `In de app: ${ALSO[event]}`;
            const notes = [
              ...(listed && also.includes(event) ? [`Hier hoort ook bij: ${ALSO[event]}.`] : []),
              ...(fixed ? [fixed] : []),
              ...(evenWhenOff && !fixed
                ? ["Niemand anders heeft dit aan staan. Daarom krijg je het ook als je het uitzet."]
                : []),
            ];
            return (
              <label key={event} className="flex items-center justify-between gap-3 rounded border border-ink-100 px-3 py-2 text-sm">
                <span className={fixed ? "text-ink-500" : "text-ink-900"}>
                  {what}
                  {notes.map((note) => (
                    <span key={note} className="mt-0.5 block text-xs text-ink-500">{note}</span>
                  ))}
                </span>
                <input
                  type="checkbox"
                  name={`ev_${event}`}
                  defaultChecked={on}
                  disabled={Boolean(fixed)}
                  className="h-4 w-4 shrink-0 accent-burgundy"
                />
              </label>
            );
          })}
          {mine.length === 0 ? <p className="text-sm text-ink-700">Je krijgt nu geen berichten.</p> : null}
          {switches.length > 0 ? (
            <button type="submit" className="mt-2 rounded-full bg-burgundy px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900">
              Meldingen opslaan
            </button>
          ) : null}
        </form>

        {notMine.length > 0 ? (
          <div className="mt-5 border-t border-ink-100 pt-4">
            <h3 className="text-sm font-medium text-ink-900">Dit krijg je niet</h3>
            <p className="mt-1 text-xs text-ink-500">
              Dit gaat naar een collega, of het staat voor iedereen uit. De beheerder kan dat veranderen.
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-700">
              {notMine.map(({ event }) => (
                <li key={event}>{EVENT_LABELS[event]}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </div>
  );
}
