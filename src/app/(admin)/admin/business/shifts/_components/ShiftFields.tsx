import type { ReactNode } from "react";

import { Checkbox, Input, MoneyInput, Select, Textarea } from "@/components/forms/Fields";
import { segmentEnum } from "@/lib/db/schema";
import { MAX_ORDER_NUMBER } from "@/lib/domain/invoice-lines";
import { SHIFT_CHOICES, type ShiftFields as Shift } from "@/lib/domain/shift-changes";
import type { Contact } from "@/lib/domain/shift-defaults";
import { SHIFT_ROLE_VALUES } from "@/lib/domain/shifts";
import { dutchInputValue } from "@/lib/dutch-time";
import { formatSegment, formatShiftRole } from "@/lib/labels";

/** A line at a field that was filled in for somebody. `look`: yellow, because they have to check it. */
export type FieldNote = { text: string; look?: boolean };
export type FieldNotes = {
  [field in "startsAt" | "endsAt" | "roleNeeded" | "headcount" | "city" | "location" | "dressCode"]?: FieldNote;
};

/**
 * Every field of a shift, for a new one and for one that is being changed. `readShiftForm` reads
 * them, and `readTypedContact` who the chef asks for. For a new one `shift` holds what is known.
 * Two columns on a wide screen: put it in a form with `grid gap-4 md:grid-cols-2`.
 */
export function ShiftFields({
  shift,
  contact,
  ratesHint,
  notes = {},
}: {
  shift?: Partial<Shift>;
  contact?: Contact;
  ratesHint: string;
  notes?: FieldNotes;
}) {
  return (
    <>
      <Field label="Starttijd" note={notes.startsAt}>
        <Input name="startsAt" type="datetime-local" required defaultValue={shift?.startsAt && dutchInputValue(shift.startsAt)} />
      </Field>
      <Field label="Eindtijd" note={notes.endsAt}>
        <Input name="endsAt" type="datetime-local" required defaultValue={shift?.endsAt && dutchInputValue(shift.endsAt)} />
      </Field>
      <Field label="Rol nodig" note={notes.roleNeeded}>
        <Select name="roleNeeded" required defaultValue={shift?.roleNeeded ?? ""}>
          {shift?.roleNeeded ? null : <option value="">— Kies rol —</option>}
          {SHIFT_ROLE_VALUES.map((role) => (
            <option key={role} value={role}>
              {formatShiftRole(role)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Segment">
        <Select name="segment" defaultValue={shift?.segment ?? ""}>
          <option value="">— Geen —</option>
          {segmentEnum.enumValues.map((segment) => (
            <option key={segment} value={segment}>
              {formatSegment(segment)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Aantal personen" note={notes.headcount}>
        <Input name="headcount" inputMode="numeric" required defaultValue={shift && "headcount" in shift ? shift.headcount : 1} />
      </Field>
      <Field label="Ordernummer klant" hint="Komt op de factuur.">
        <Input name="clientReference" maxLength={MAX_ORDER_NUMBER} defaultValue={shift?.clientReference ?? ""} />
      </Field>
      <Field label="Stad" note={notes.city}>
        <Input name="city" defaultValue={shift?.city ?? ""} />
      </Field>
      <Field label="Locatie / adres" hint="Leeg: het adres van de klant, als de dienst in dezelfde stad is." note={notes.location}>
        <Input name="location" defaultValue={shift?.location ?? ""} />
      </Field>
      <Field label="Melden bij" hint="Leeg: de contactpersoon van de klant. Een chef leest dit na een ja.">
        <Input name="onsiteContactName" autoComplete="off" defaultValue={contact?.name ?? ""} />
      </Field>
      <Field label="Telefoon op de werkplek">
        <Input name="onsiteContactPhone" type="tel" autoComplete="off" defaultValue={contact?.phone ?? ""} />
      </Field>
      <Field label="Tarief klant (€/uur)">
        <MoneyInput name="clientRateEur" cents={shift?.clientRateCents || null} placeholder="42,50" />
      </Field>
      <Field label="Tarief chef (€/uur)">
        <MoneyInput name="chefRateEur" cents={shift?.chefRateCents || null} placeholder="42,50" />
      </Field>
      <p className="text-xs text-ink-500 md:col-span-2">{ratesHint}</p>

      <fieldset className="rounded-lg border border-ink-200 p-4 md:col-span-2">
        <legend className="px-1 font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
          Kenmerken van deze dienst
        </legend>
        <p className="mb-3 text-xs text-ink-500">Wat een chef vooraf wil weten. Laat leeg wat niet van toepassing is.</p>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Kledingeis" hint="Leeg: wat deze klant altijd vraagt." note={notes.dressCode}>
            <Textarea name="dressCode" rows={2} placeholder="zwart uniform, eigen messen" defaultValue={shift?.dressCode ?? ""} />
          </Field>
          <Field label="Taal vereist">
            <Input name="languageRequired" placeholder="Nederlands, Engels" defaultValue={shift?.languageRequired ?? ""} />
          </Field>
          <Field label="Minimale ervaring (jaren)">
            <Input name="minExperience" inputMode="numeric" defaultValue={shift?.minExperience ?? ""} />
          </Field>
          <Field label="Keukentype">
            <Input name="kitchenType" placeholder="à la carte, banqueting" defaultValue={shift?.kitchenType ?? ""} />
          </Field>
          <Choice label="Solo of team" name="soloOrTeam" now={shift?.soloOrTeam} />
          <Choice label="Servicestijl" name="serviceStyle" now={shift?.serviceStyle} />
        </div>
        <div className="mt-2 flex flex-wrap gap-x-5 [&>label]:min-h-11">
          <Checkbox name="parkingAvailable" label="Parkeren beschikbaar" defaultChecked={shift?.parkingAvailable === true} />
          <Checkbox name="mealIncluded" label="Maaltijd inbegrepen" defaultChecked={shift?.mealIncluded === true} />
          <Checkbox name="startFlexible" label="Starttijd is flexibel" defaultChecked={shift?.startFlexible === true} />
        </div>
      </fieldset>

      <Field label="Notitie voor de chef" hint="De chef leest dit in de uitnodiging en bij de dienst.">
        <Textarea name="chefVisibleNotes" rows={3} defaultValue={shift?.chefVisibleNotes ?? ""} />
      </Field>
      <Field label="Notitie voor kantoor" hint="Alleen collega's van Chef & Serve zien dit, de chef en de klant niet.">
        <Textarea name="notes" rows={3} defaultValue={shift?.notes ?? ""} />
      </Field>
    </>
  );
}

export function Field({ label, hint, note, children }: { label: string; hint?: string; note?: FieldNote; children: ReactNode }) {
  return (
    <label className={note?.look ? "block rounded bg-amber-100 p-2 ring-1 ring-amber-400" : "block"}>
      <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.2em] text-ink-500">{label}</span>
      {children}
      {note ? <span className="mt-1 block text-xs text-ink-900 [overflow-wrap:anywhere]">{note.text}</span> : null}
      {hint ? <span className="mt-1 block text-xs text-ink-500">{hint}</span> : null}
    </label>
  );
}

function Choice({ label, name, now }: { label: string; name: keyof typeof SHIFT_CHOICES; now?: string | null }) {
  const choices: Record<string, string> = SHIFT_CHOICES[name];
  return (
    <Field label={label}>
      <Select name={name} defaultValue={now ?? ""}>
        <option value="">niet opgegeven</option>
        {now && !choices[now] ? <option value={now}>{now}</option> : null}
        {Object.entries(choices).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </Select>
    </Field>
  );
}
