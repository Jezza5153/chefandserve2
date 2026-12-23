import { asc, isNull } from "drizzle-orm";
import Link from "next/link";
import { redirect } from "next/navigation";

import { SHIFT_ANSWERS } from "../../answers";
import { readTypedTime } from "../../typed-time";
import { AnswerForm } from "@/components/forms/AnswerForm";
import { fieldClass, MoneyInput } from "@/components/forms/Fields";
import { db } from "@/lib/db/client";
import { clients, segmentEnum } from "@/lib/db/schema";
import { createShift as createShiftDomain, SHIFT_ROLE_VALUES } from "@/lib/domain/shifts";
import { formatSegment, formatShiftRole } from "@/lib/labels";
import { hasPermission, requirePermission } from "@/lib/permissions";
import { answerUrl } from "@/lib/portal-answers";
import { typedFields } from "@/lib/typed-fields";

export const metadata = { title: "Nieuwe shift" };

/** Comes back here with the new client chosen. */
const NEW_CLIENT = "/admin/business/clients/new?terug=dienst";

export default async function NewShiftPage({
  searchParams,
}: {
  searchParams: Promise<{ clientId?: string }>;
}) {
  const session = await requirePermission("shifts", "write");
  const mayAddClient = await hasPermission(session, "clients", "write");
  const params = await searchParams;

  const clientList = await db
    .select({
      id: clients.id,
      companyName: clients.companyName,
    })
    .from(clients)
    .where(isNull(clients.deletedAt))
    .orderBy(asc(clients.companyName));

  async function createShift(_previous: string | null, formData: FormData): Promise<string | null> {
    "use server";
    const session = await requirePermission("shifts", "write");
    const typed = typedFields(formData);
    const clientId = typed.required("clientId", "Klant");
    const starts = readTypedTime("Starttijd", typed.text("startsAt"));
    const ends = readTypedTime("Eindtijd", typed.text("endsAt"));
    const roleNeeded = typed.choice("roleNeeded", "Rol nodig", SHIFT_ROLE_VALUES, true);
    const segment = typed.choice("segment", "Segment", segmentEnum.enumValues);
    const headcount = typed.whole("headcount", "Aantal personen", 1, 100, true);
    const clientRateCents = typed.rate("clientRateEur", "Tarief klant");
    const chefRateCents = typed.rate("chefRateEur", "Tarief chef");
    const minExperience = typed.whole("minExperience", "Minimale ervaring", 0, 70);
    if (!starts.at) return starts.error;
    if (!ends.at) return ends.error;
    const problem = typed.problem();
    if (problem) return problem;

    // Domain extraction (wave PR-8): the UI and the AI tool share ONE createShift().
    const result = await createShiftDomain({
      clientId,
      startsAt: starts.at,
      endsAt: ends.at,
      roleNeeded: roleNeeded!,
      segment,
      headcount: headcount!,
      city: typed.text("city") || null,
      location: typed.text("location") || null,
      clientRateCents,
      chefRateCents,
      notes: typed.text("notes") || null,
      chefVisibleNotes: typed.text("chefVisibleNotes") || null,
      // Kenmerken: leeg gelaten velden blijven NULL — een dienst zonder eisen is
      // een dienst zonder eisen, geen dienst die "nee" zegt tegen alles.
      dressCode: typed.text("dressCode") || null,
      languageRequired: typed.text("languageRequired") || null,
      minExperience,
      kitchenType: typed.text("kitchenType") || null,
      soloOrTeam: typed.text("soloOrTeam") || null,
      serviceStyle: typed.text("serviceStyle") || null,
      parkingAvailable: formData.get("parkingAvailable") === "on" ? true : null,
      mealIncluded: formData.get("mealIncluded") === "on" ? true : null,
      startFlexible: formData.get("startFlexible") === "on" ? true : null,
      createdBy: session.user.id,
    });
    if (!result.ok) return result.error;

    redirect(answerUrl(`/admin/business/shifts/${result.shiftId}`, SHIFT_ANSWERS, "created"));
  }

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <Link
          href="/admin/business/shifts"
          className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
        >
          ← Shifts
        </Link>
      </div>

      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Nieuwe shift
      </p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">
        Plan een shift
      </h1>
      <p className="mt-3 text-sm text-ink-700">
        Vul de shift-details in. Na opslaan kun je chefs matchen via de
        "Match chefs" knop op de detail-pagina.
      </p>

      {clientList.length === 0 && (
        <div className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          Er zijn nog geen klanten.{" "}
          {mayAddClient ? (
            <Link href={NEW_CLIENT} className="underline">
              Voeg een klant toe
            </Link>
          ) : (
            "Vraag een collega die klanten mag toevoegen"
          )}
          .
        </div>
      )}

      <AnswerForm
        action={createShift}
        className="mt-8 grid gap-4 rounded-lg border border-ink-200 bg-white p-6 md:grid-cols-2"
      >
        <div className="md:col-span-2">
          <Field
            label="Klant"
            name="clientId"
            as="select"
            required
            defaultValue={params.clientId ?? ""}
            options={[
              { value: "", label: "— Kies klant —" },
              ...clientList.map((c) => ({ value: c.id, label: c.companyName })),
            ]}
          />
          {mayAddClient ? (
            <p className="mt-1 text-xs text-ink-500">
              Staat de klant er niet bij?{" "}
              <Link href={NEW_CLIENT} className="text-burgundy underline-offset-4 hover:underline">
                Nieuwe klant
              </Link>
              . Doe dit eerst: wat je hieronder invult, blijft dan niet staan.
            </p>
          ) : null}
        </div>
        <Field
          label="Starttijd"
          name="startsAt"
          type="datetime-local"
          required
        />
        <Field
          label="Eindtijd"
          name="endsAt"
          type="datetime-local"
          required
        />
        <Field
          label="Rol nodig"
          name="roleNeeded"
          as="select"
          required
          options={SHIFT_ROLE_VALUES.map((r) => ({ value: r, label: formatShiftRole(r) }))}
        />
        <Field
          label="Segment"
          name="segment"
          as="select"
          options={[
            { value: "", label: "— Geen —" },
            ...segmentEnum.enumValues.map((s) => ({ value: s, label: formatSegment(s) })),
          ]}
        />
        <Field
          label="Aantal personen"
          name="headcount"
          inputMode="numeric"
          defaultValue="1"
          required
        />
        <Field label="Stad" name="city" />
        <Field
          label="Locatie / adres"
          name="location"
        />
        <Rate label="Tarief klant (€/uur)" name="clientRateEur" />
        <Rate label="Tarief chef (€/uur)" name="chefRateEur" />
        <p className="text-xs text-ink-500 md:col-span-2">
          Laat je een tarief leeg, dan vullen we het standaardtarief van deze rol in, als dat er is.
        </p>
        {/* Kenmerken — dit is wat de chef vooraf wil weten en wat de matcher straks kan
            gebruiken. Alles optioneel: leeg laten betekent "geen eis", niet "nee". */}
        <fieldset className="md:col-span-2 rounded-lg border border-ink-200 p-4">
          <legend className="px-1 font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
            Kenmerken van deze dienst
          </legend>
          <p className="mb-3 text-xs text-ink-500">
            Wat een chef vooraf wil weten. Laat leeg wat niet van toepassing is.
          </p>
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Kledingeis" name="dressCode" placeholder="zwart uniform, eigen messen" />
            <Field label="Taal vereist" name="languageRequired" placeholder="Nederlands, Engels" />
            <Field label="Minimale ervaring (jaren)" name="minExperience" inputMode="numeric" />
            <Field label="Keukentype" name="kitchenType" placeholder="à la carte, banqueting" />
            <label className="flex flex-col gap-1">
              <span className="font-ui text-[10px] uppercase tracking-wider text-ink-500">Solo of team</span>
              <select name="soloOrTeam" defaultValue="" className="rounded border border-ink-300 px-2 py-2 text-sm">
                <option value="">niet opgegeven</option>
                <option value="solo">solo</option>
                <option value="team">in een team</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-ui text-[10px] uppercase tracking-wider text-ink-500">Servicestijl</span>
              <select name="serviceStyle" defaultValue="" className="rounded border border-ink-300 px-2 py-2 text-sm">
                <option value="">niet opgegeven</option>
                <option value="prep">voorbereiding</option>
                <option value="live">live cooking</option>
                <option value="buffet">buffet</option>
                <option value="fine_dining">fine dining</option>
              </select>
            </label>
          </div>
          <div className="mt-4 flex flex-wrap gap-5">
            <label className="flex items-center gap-2 text-sm text-ink-700">
              <input type="checkbox" name="parkingAvailable" /> Parkeren beschikbaar
            </label>
            <label className="flex items-center gap-2 text-sm text-ink-700">
              <input type="checkbox" name="mealIncluded" /> Maaltijd inbegrepen
            </label>
            <label className="flex items-center gap-2 text-sm text-ink-700">
              <input type="checkbox" name="startFlexible" /> Starttijd is flexibel
            </label>
          </div>
        </fieldset>

        <Field
          label="Notitie voor de chef"
          name="chefVisibleNotes"
          as="textarea"
          hint="De chef leest dit in de uitnodiging en bij de dienst."
        />
        <Field
          label="Notitie voor kantoor"
          name="notes"
          as="textarea"
          hint="Alleen collega's van Chef & Serve zien dit, de chef en de klant niet."
        />
        <div className="md:col-span-2 flex justify-end">
          <button
            type="submit"
            className="rounded-full bg-burgundy px-6 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900"
          >
            Shift opslaan
          </button>
        </div>
      </AnswerForm>
    </div>
  );
}

/* ----- helpers ----- */
const labelClass = "mb-1 block font-ui text-[10px] uppercase tracking-[0.2em] text-ink-500";

function Rate({ label, name }: { label: string; name: string }) {
  return (
    <label className="block">
      <span className={labelClass}>{label}</span>
      <MoneyInput name={name} placeholder="42,50" />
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
  /** Example text — for the optional requirement fields, where "wat kan ik hier invullen"
      is the actual barrier to filling them in at all. */
  placeholder?: string;
  hint?: string;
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
  placeholder,
  hint,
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
          rows={3}
          className={baseClass}
        />
      ) : as === "select" ? (
        <select name={name} defaultValue={defaultValue} required={required} className={baseClass}>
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
          placeholder={placeholder}
          className={baseClass}
        />
      )}
      {hint ? <span className="mt-1 block text-xs text-ink-500">{hint}</span> : null}
    </label>
  );
}
