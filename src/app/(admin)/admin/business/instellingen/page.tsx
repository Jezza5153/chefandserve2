/**
 * /admin/business/instellingen — company-wide operational settings (PR-SET-1).
 *
 * Distinct from /admin/account/instellingen (per-user). These toggles apply to
 * the WHOLE business and are owner + super_admin only. V1: the hours-reminders
 * worker on/off switch (business_settings 'hours_reminders'); the Railway worker
 * reads the same flag via raw SQL. Room for future toggles (SLAs, default rates).
 *
 * Gate is requirePermission("settings", "write") for now → becomes requirePermission("settings",
 * "write") once the permission gates land (Workstream C, phase C3).
 */

import { redirect } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { recordAuditFromRequest } from "@/lib/audit";
import {
  dailyBriefingForm,
  getDailyBriefingConfig,
  getFlag,
  invalidateSettingCache,
  readersField,
  setDailyBriefing,
  setFlag,
  SETTING_KEYS,
  type DailyBriefingForm,
} from "@/lib/business-settings";
import { officePeople } from "@/lib/domain/office-people";
import { morningReaders } from "@/lib/notifications";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { shownAnswer, type Answer } from "@/lib/portal-answers";
import { alsoChanged, refusedBecause } from "@/lib/settings-form";
import { typedFields } from "@/lib/typed-fields";

import { AnswerNote } from "../AnswerNote";

export const metadata = { title: "Bedrijfsinstellingen" };
export const dynamic = "force-dynamic";

const PAGE = "/admin/business/instellingen";
const SAVED: Answer = { tone: "done", text: "Instelling opgeslagen." };
const ANSWERS = {
  hours_reminders: SAVED,
  availability_reminders: SAVED,
  daily_briefing: SAVED,
  same: { tone: "done", text: "Er is niets gewijzigd: zo stond het al." },
} as const satisfies Record<string, Answer>;

/** The fields of the dagstart, as the screen calls them. */
const DAGSTART = new Map<string, string>([
  ["enabled", "Ochtendbriefing"],
  ["hour", "Tijdstip"],
  ["to", "Wie hem krijgt"],
  ["app", "Melding in dashboard"],
  ["email", "E-mail"],
  ["whatsapp", "WhatsApp"],
]);
const atHour = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/** A value as the screen says it. */
const shown = (people: { id: string; name: string | null }[], field: string, value: unknown) =>
  field === "to"
    ? String(value).split(",").filter(Boolean).map((id) => people.find((p) => p.id === id)?.name ?? "iemand die weg is").join(", ") || "de eigenaar"
    : typeof value === "number" ? atHour(value) : String(value);

export default async function BedrijfsinstellingenPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; ook?: string }>;
}) {
  const session = await requirePermission("settings", "write");
  const sp = await searchParams;
  // Another server may have saved something since this one last looked.
  invalidateSettingCache();
  const hoursRemindersOn = await getFlag(SETTING_KEYS.hoursReminders);
  const availabilityRemindersOn = await getFlag(SETTING_KEYS.availabilityReminders);
  const briefing = await getDailyBriefingConfig();
  const opened = dailyBriefingForm(briefing);
  const people = await officePeople();
  const readers = (await morningReaders(briefing.to)).map(({ id, email }) => (id === session.user.id ? "jij" : people.find((p) => p.id === id)?.name ?? email));
  const mayAsk = (await hasPermission(session, "assistant", "use")) && (await hasPermission(session, "cockpit", "read"));
  // Changed by somebody else in the meantime: the address names the fields, the values are those of now.
  const others = String(sp.ook ?? "").split(",").flatMap((field) => {
    const label = DAGSTART.get(field);
    return label ? [`${label} (nu ${shown(people, field, opened[field as keyof DailyBriefingForm])})`] : [];
  });
  const answer = shownAnswer(ANSWERS, { ok: sp.ok });

  async function saveHoursReminders(formData: FormData) {
    "use server";
    const s = await requirePermission("settings", "write");
    const enabled = formData.get("enabled") === "on";
    await setFlag(SETTING_KEYS.hoursReminders, enabled, s.user.id);
    await recordAuditFromRequest({
      userId: s.user.id,
      action: "business_settings.updated",
      resource: "business_settings",
      resourceId: SETTING_KEYS.hoursReminders,
      after: { key: SETTING_KEYS.hoursReminders, enabled },
    });
    redirect("/admin/business/instellingen?ok=hours_reminders");
  }

  async function saveAvailabilityReminders(formData: FormData) {
    "use server";
    const s = await requirePermission("settings", "write");
    const enabled = formData.get("enabled") === "on";
    await setFlag(SETTING_KEYS.availabilityReminders, enabled, s.user.id);
    await recordAuditFromRequest({
      userId: s.user.id,
      action: "settings.update",
      resource: "business_settings",
      resourceId: SETTING_KEYS.availabilityReminders,
      after: { key: SETTING_KEYS.availabilityReminders, enabled },
    });
    redirect("/admin/business/instellingen?ok=availability_reminders");
  }

  async function saveDailyBriefing(_previous: string | null, formData: FormData): Promise<string> {
    "use server";
    const s = await requirePermission("settings", "write");
    const typed = typedFields(formData);
    const hour = typed.whole("hour", "Tijdstip", 0, 23, true);
    if (hour === null) return typed.problem()!;
    const box = (field: string) => (formData.get(field) === "on" ? "aan" : "uit");
    const form: DailyBriefingForm = {
      enabled: box("enabled"),
      hour,
      to: readersField(formData.getAll("to").map(String).filter((id) => people.some((p) => p.id === id))),
      app: box("ch_app"),
      email: box("ch_email"),
      whatsapp: box("ch_whatsapp"),
    };
    const res = await setDailyBriefing(form, s.user.id, opened);
    if (!res.ok) {
      return refusedBecause(
        res.clash.map(({ field, was, now }) => `${DAGSTART.get(field)} (was ${shown(people, field, was)}, nu ${shown(people, field, now)})`),
      );
    }
    const changed = res.meanwhile.map(({ field }) => field).join(",");
    redirect(`${PAGE}?ok=${res.saved ? "daily_briefing" : "same"}${changed ? `&ook=${changed}` : ""}`);
  }

  return (
    <div className="mx-auto max-w-2xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Bedrijf</p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900">Bedrijfsinstellingen</h1>
      <p className="mt-2 text-sm text-ink-500">
        Deze instellingen gelden voor het hele bedrijf — niet alleen voor jouw account.
      </p>

      <AnswerNote
        answer={answer && others.length > 0 ? { ...answer, tone: "attention" } : answer}
        more={others.length > 0 ? alsoChanged(others) : null}
      />

      {/* ───── Automatisering: uren-herinneringen ───── */}
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
        <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Automatisering</h2>
        <form action={saveHoursReminders} className="mt-3">
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              name="enabled"
              defaultChecked={hoursRemindersOn}
              className="mt-1 h-4 w-4 rounded border-ink-300 text-burgundy focus:ring-burgundy"
            />
            <span>
              <span className="block text-sm font-medium text-ink-900">Uren-herinneringen</span>
              <span className="mt-0.5 block text-sm text-ink-500">
                Stuurt automatisch herinneringen: een chef die zijn uren niet indient (na 24u en
                72u), een klant die de uren niet tekent (na 5 dagen), en een melding aan kantoor
                na 10 dagen.{" "}
                <strong className="text-ink-700">
                  Geldt voor het hele bedrijf en verstuurt e-mails naar klanten en chefs.
                </strong>
              </span>
              <span className="mt-1 block font-ui text-[11px] text-ink-400">
                Status nu: {hoursRemindersOn ? "aan" : "uit"} · draait dagelijks om 09:00.
              </span>
            </span>
          </label>
          <div className="mt-4">
            <button
              type="submit"
              className="rounded-full bg-burgundy px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.14em] text-white hover:bg-burgundy-900"
            >
              Opslaan
            </button>
          </div>
        </form>
      </section>

      {/* ───── Automatisering: beschikbaarheids-herinnering ───── */}
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
        <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Beschikbaarheid</h2>
        <form action={saveAvailabilityReminders} className="mt-3">
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              name="enabled"
              defaultChecked={availabilityRemindersOn}
              className="mt-1 h-4 w-4 rounded border-ink-300 text-burgundy focus:ring-burgundy"
            />
            <span>
              <span className="block text-sm font-medium text-ink-900">Beschikbaarheids-herinnering</span>
              <span className="mt-0.5 block text-sm text-ink-500">
                Vraagt actieve chefs elke donderdagochtend om 09:00 de dagen aan te tikken die ze
                wél kunnen werken (e-mail + melding in de app, met directe link naar de kalender).{" "}
                <strong className="text-ink-700">
                  Hoe meer chefs invullen, hoe beter “wie kan zaterdag?” en de spoed-matching werken.
                </strong>
              </span>
              <span className="mt-1 block font-ui text-[11px] text-ink-400">
                Status nu: {availabilityRemindersOn ? "aan" : "uit"} · draait donderdag om 09:00.
              </span>
            </span>
          </label>
          <button
            type="submit"
            className="mt-4 rounded-full bg-burgundy px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.14em] text-white hover:bg-burgundy-900"
          >
            Opslaan
          </button>
        </form>
      </section>

      {/* ───── Dagstart: proactieve ochtendbriefing ───── */}
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
        <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Dagstart</h2>
        {/* Fresh after every save: a field that still held an older value would put it back the next time. */}
        <AnswerForm key={JSON.stringify(opened)} action={saveDailyBriefing} className="mt-3 space-y-4">
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              name="enabled"
              defaultChecked={briefing.enabled}
              className="mt-1 h-4 w-4 rounded border-ink-300 text-burgundy focus:ring-burgundy"
            />
            <span>
              <span className="block text-sm font-medium text-ink-900">Ochtendbriefing (dagstart)</span>
              <span className="mt-0.5 block text-sm text-ink-500">
                Elke ochtend een korte samenvatting: wat klaarstaat, je eigen afspraken en taken, een
                terugblik op gisteren (gedraaide diensten, uren die nog niet rond zijn, nieuwe
                opmerkingen van hotels) en vandaag (geplande diensten, open plekken, uren die op
                goedkeuring wachten, verlopende documenten). Iedereen leest alleen wat diens rol mag zien.
              </span>
            </span>
          </label>

          <div className="flex flex-wrap items-end gap-6 pl-7">
            <label className="block">
              <span className="block text-sm font-medium text-ink-900">Tijdstip</span>
              <span className="mt-0.5 block text-xs text-ink-500">Nederlandse tijd</span>
              <select
                name="hour"
                defaultValue={String(briefing.hour)}
                className="mt-1 rounded border border-ink-300 bg-white px-3 py-1.5 text-sm focus:border-burgundy focus:ring-burgundy"
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {atHour(h)}
                  </option>
                ))}
              </select>
            </label>

            <fieldset className="flex flex-col gap-1.5">
              <legend className="text-sm font-medium text-ink-900">Kanalen</legend>
              <label className="flex items-center gap-2 text-sm text-ink-700">
                <input type="checkbox" name="ch_app" defaultChecked={briefing.channels.app} className="h-4 w-4 rounded border-ink-300 text-burgundy focus:ring-burgundy" />
                Melding in dashboard
              </label>
              <label className="flex items-center gap-2 text-sm text-ink-700">
                <input type="checkbox" name="ch_email" defaultChecked={briefing.channels.email} className="h-4 w-4 rounded border-ink-300 text-burgundy focus:ring-burgundy" />
                E-mail
              </label>
              <label className="flex items-center gap-2 text-sm text-ink-400">
                <input type="checkbox" name="ch_whatsapp" defaultChecked={briefing.channels.whatsapp} className="h-4 w-4 rounded border-ink-300 text-burgundy focus:ring-burgundy" />
                WhatsApp <span className="text-[11px]">(binnenkort — na goedkeuring template)</span>
              </label>
            </fieldset>

            <fieldset className="flex flex-col gap-1.5">
              <legend className="text-sm font-medium text-ink-900">Wie hem krijgt</legend>
              {people.map(({ id, name }) => (
                <label key={id} className="flex items-center gap-2 text-sm text-ink-700">
                  <input type="checkbox" name="to" value={id} defaultChecked={briefing.to.includes(id)} className="h-4 w-4 rounded border-ink-300 text-burgundy focus:ring-burgundy" />
                  {name}
                </label>
              ))}
              <span className="text-xs text-ink-500">Niemand aangevinkt: de eigenaar met het oudste account.</span>
            </fieldset>
          </div>

          <p className="pl-7 font-ui text-[11px] text-ink-400">
            Status nu: {briefing.enabled ? `aan · ${atHour(briefing.hour)}` : "uit"}.{" "}
            {briefing.enabled && !briefing.channels.app && !briefing.channels.email
              ? "Er staat geen kanaal aan dat werkt, dus er gaat niets uit. "
              : null}
            {readers.length === 0
              ? "Er is geen actieve eigenaar, dus er is niemand die hem krijgt."
              : `De briefing gaat naar: ${readers.join(", ")}.`}
            {mayAsk ? ` Je kunt 'm ook altijd opvragen bij de assistent ("geef me mijn dagstart").` : null}
          </p>

          <div className="pl-7">
            <button
              type="submit"
              className="rounded-full bg-burgundy px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.14em] text-white hover:bg-burgundy-900"
            >
              Opslaan
            </button>
          </div>
        </AnswerForm>
      </section>
    </div>
  );
}
