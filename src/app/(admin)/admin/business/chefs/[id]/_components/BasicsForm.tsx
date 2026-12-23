import type { ReactNode } from "react";

import type { AnswerAction } from "@/components/forms/AnswerForm";
import { fieldClass, MoneyInput } from "@/components/forms/Fields";
import { chefs } from "@/lib/db/schema";
import { formatChefRole, formatSegment } from "@/lib/labels";
import { SHARED_EMAIL_ASK, SHARED_EMAIL_FIELD } from "@/lib/domain/shared-email";
import { skillTagsByCategory } from "@/lib/domain/skill-tags";

import { SharedEmailForm } from "../../../SharedEmailForm";

type ChefRow = typeof chefs.$inferSelect;

/**
 * Chef basics editor. `updateBasics` stays in page.tsx (it closes over the route `id`) and arrives
 * as a prop; the check of every field is in `updateChefBasics`. The whole form is the card.
 */
export function BasicsForm({
  chef,
  updateBasics,
  VAKNIVEAU_OPTIONS,
  SEGMENT_OPTIONS,
}: {
  chef: ChefRow;
  updateBasics: AnswerAction;
  VAKNIVEAU_OPTIONS: readonly string[];
  SEGMENT_OPTIONS: readonly string[];
}) {
  return (
    <SharedEmailForm
      action={updateBasics}
      ask={SHARED_EMAIL_ASK}
      field={SHARED_EMAIL_FIELD}
      className="mt-8 grid gap-4 rounded-lg border border-ink-200 bg-white p-6 md:grid-cols-2"
    >
      <Field label="Volledige naam" name="fullName" defaultValue={chef.fullName} required />
      <Field
        label="Status"
        name="status"
        as="select"
        defaultValue={chef.status}
        options={[
          { value: "onboarding", label: "Onboarding" },
          { value: "active", label: "Actief" },
          { value: "paused", label: "Gepauzeerd" },
          { value: "inactive", label: "Inactief" },
          { value: "archived", label: "Gearchiveerd" },
        ]}
      />
      <Field label="E-mail" name="email" type="email" defaultValue={chef.email ?? ""} />
      <Field label="Telefoon" name="phone" defaultValue={chef.phone ?? ""} />
      <Field label="Stad / regio" name="city" defaultValue={chef.city ?? ""} />
      <Field
        label="Jaren ervaring"
        name="yearsExperience"
        inputMode="numeric"
        defaultValue={chef.yearsExperience?.toString() ?? ""}
      />

      <Field
        label="Vakniveau"
        name="vakniveau"
        as="select"
        defaultValue={chef.vakniveau ?? ""}
        options={[
          { value: "", label: "— Geen —" },
          ...VAKNIVEAU_OPTIONS.map((v) => ({ value: v, label: formatChefRole(v) })),
        ]}
      />

      <div className="md:col-span-2">
        <div role="group" aria-label="Segmenten">
          <span className="mb-2 block font-ui text-[10px] uppercase tracking-[0.2em] text-ink-500">
            Segmenten (waar werkt deze chef?)
          </span>
          <div className="flex flex-wrap gap-2">
            {SEGMENT_OPTIONS.map((s) => (
              <Pill key={s} name="segments" value={s} checked={(chef.segments ?? []).includes(s)}>
                {formatSegment(s)}
              </Pill>
            ))}
          </div>
        </div>
      </div>

      {/* CHEF-PR5 skill tags. Previously only the chef could set these (on their own
          availability page), so the column was empty across the roster and the matcher's
          tag scoring had nothing to work with. Same pill pattern as segments above. */}
      <div className="md:col-span-2">
        <div role="group" aria-label="Vaardigheden">
          <span className="font-ui text-[10px] uppercase tracking-[0.15em] text-ink-500">
            Vaardigheden — waar kun je deze chef op inzetten?
          </span>
          <span className="mt-1 block text-[11px] text-ink-500">
            Dit is de gestructureerde lijst waar de matching en de assistent op zoeken.
            Specialties hieronder is vrije tekst en telt niet mee in de score.
          </span>
          <div className="mt-3 space-y-3">
            {skillTagsByCategory().map((group) => (
              <div key={group.category}>
                <span className="font-ui text-[10px] uppercase tracking-[0.15em] text-ink-400">
                  {group.label}
                </span>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {group.tags.map((t) => (
                    <Pill key={t.key} name="skillTags" value={t.key} checked={(chef.skillTags ?? []).includes(t.key)}>
                      {t.label}
                    </Pill>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="md:col-span-2">
        <Field
          label="Specialties (vrije tekst — komma-gescheiden of vrij)"
          name="specialties"
          defaultValue={chef.specialties ?? ""}
        />
      </div>

      <Field
        label="Talen (komma-gescheiden, bv. NL, EN, FR)"
        name="languages"
        defaultValue={(chef.languages ?? []).join(", ")}
      />

      {/* Address + travel radius. Nothing in the office could write these, so postcode was
          null across the roster — which meant scripts/geocode-backfill.mts had nothing to
          geocode, latitude stayed null, and the travel-radius adjustment could never fire
          (it needs BOTH a chef and a shift LatLng). The dashboard's "postcode of tarief
          ontbreekt · Aanvullen" card linked here and offered no way to fill it in. */}
      <Field label="Straat" name="street" defaultValue={chef.street ?? ""} />
      <Field label="Huisnummer" name="houseNumber" defaultValue={chef.houseNumber ?? ""} />
      <div>
        <Field label="Postcode (bv. 1011 AB)" name="postcode" defaultValue={chef.postcode ?? ""} />
        <span className="mt-1 block text-[11px] text-ink-500">
          Nodig om reisafstand te kunnen berekenen — zonder postcode telt reisafstand niet mee
          in de match.
        </span>
      </div>
      <Field
        label="Max reisafstand (km, enkele reis)"
        name="travelRadiusKm"
        inputMode="numeric"
        defaultValue={chef.travelRadiusKm != null ? String(chef.travelRadiusKm) : ""}
      />

      <div />

      <Rate label="Tarief van (€/uur)" name="hourlyRateMinEur" cents={chef.hourlyRateMinCents} />
      <Rate label="Tarief tot (€/uur)" name="hourlyRateMaxEur" cents={chef.hourlyRateMaxCents} />

      <div className="md:col-span-2">
        <Field
          label="Notities (Maarten's tribal knowledge)"
          name="notes"
          as="textarea"
          defaultValue={chef.notes ?? ""}
        />
      </div>
      <div className="md:col-span-2 flex justify-end">
        <button
          type="submit"
          className="rounded-full bg-burgundy px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900"
        >
          Opslaan
        </button>
      </div>
    </SharedEmailForm>
  );
}

/* ----- helpers ----- */

const labelClass = "mb-1 block font-ui text-[10px] uppercase tracking-[0.2em] text-ink-500";

function Rate({ label, name, cents }: { label: string; name: string; cents: number | null }) {
  return (
    <label className="block">
      <span className={labelClass}>{label}</span>
      <MoneyInput name={name} cents={cents} placeholder="42,50" />
    </label>
  );
}

/** Its color follows the click, not only what was saved. */
function Pill({ name, value, checked, children }: { name: string; value: string; checked: boolean; children: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded-full border border-ink-200 bg-white px-3 py-1.5 font-ui text-[11px] uppercase tracking-[0.15em] text-ink-700 hover:border-burgundy/40 has-[:checked]:border-burgundy has-[:checked]:bg-burgundy has-[:checked]:text-white has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-burgundy has-[:focus-visible]:ring-offset-2">
      <input type="checkbox" name={name} value={value} defaultChecked={checked} className="sr-only" />
      {children}
    </label>
  );
}

type FieldProps = {
  label: string;
  name: string;
  type?: string;
  inputMode?: "numeric";
  defaultValue?: string;
  required?: boolean;
  as?: "input" | "textarea" | "select";
  options?: { value: string; label: string }[];
};

function Field({
  label,
  name,
  type = "text",
  inputMode,
  defaultValue = "",
  required,
  as = "input",
  options,
}: FieldProps) {
  const baseClass = `${fieldClass} placeholder-ink-500`;
  return (
    <label className="block">
      <span className={labelClass}>{label}</span>
      {as === "textarea" ? (
        <textarea
          name={name}
          defaultValue={defaultValue}
          required={required}
          rows={4}
          className={baseClass}
        />
      ) : as === "select" ? (
        // Uploading a document redraws the page. An open select only takes over the new value with a new key.
        <select key={defaultValue} name={name} defaultValue={defaultValue} className={baseClass}>
          {options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          type={type}
          inputMode={inputMode}
          name={name}
          defaultValue={defaultValue}
          required={required}
          className={baseClass}
        />
      )}
    </label>
  );
}
