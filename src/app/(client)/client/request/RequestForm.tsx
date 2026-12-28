"use client";

import { useState, type ReactNode } from "react";

import { AnswerForm, type AnswerAction } from "@/components/forms/AnswerForm";
import { btnClass, Checkbox, fieldClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import type { RequestStart } from "@/lib/domain/portal-request";
import { endsNextDay } from "@/lib/domain/portal-request-details";

const SEGMENTS = [
  { value: "casual", label: "Casual / brasserie" },
  { value: "fine_dining", label: "Fine dining" },
  { value: "hotel", label: "Hotel" },
  { value: "banqueting", label: "Banqueting" },
  { value: "catering", label: "Catering" },
  { value: "event", label: "Event" },
  { value: "corporate", label: "Corporate" },
];

function Field({ label, className = "block", children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <label className={className}>
      <span className="mb-1 block font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">{label}</span>
      {children}
    </label>
  );
}

/** The form of a request. `formId` goes along with it, so that sending it twice makes one request. */
export function RequestForm({
  action,
  formId,
  today,
  roles,
  segment,
  start,
  asks,
}: {
  action: AnswerAction;
  formId: string;
  today: string;
  roles: { value: string; label: string }[];
  /** What the profile of the client says. */
  segment: string;
  start: RequestStart;
  asks: { times: boolean; orderNumber: boolean };
}) {
  // The page can be drawn again while somebody types: the id stays the one of this form.
  const [id] = useState(formId);
  return (
    <AnswerForm action={action} className="mt-8 space-y-6">
      <input type="hidden" name="formId" value={id} />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="Welke rol *">
          <select name="roleNeeded" required defaultValue={start.role} className={fieldClass}>
            <option value="" disabled>
              Kies een rol…
            </option>
            {roles.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Segment / sfeer">
          <select name="segment" defaultValue={segment} className={fieldClass}>
            <option value="">— (zelfde als jouw profiel)</option>
            {SEGMENTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Field label="Startdatum *">
          <input type="date" name="startDate" required min={today} className={fieldClass} />
        </Field>
        <Field label="Einddatum">
          <input type="date" name="endDate" min={today} className={fieldClass} />
        </Field>
        <Field label="Aantal personen">
          <input type="number" name="headcount" min={1} max={99} defaultValue={start.headcount} className={fieldClass} />
        </Field>
      </div>

      {asks.times ? <WhenAndWhere start={start} /> : null}

      <fieldset className="min-w-0 rounded-lg border border-ink-200 p-4">
        <label className="flex min-h-11 items-center gap-2.5">
          <input type="checkbox" name="repeat" className="h-4 w-4 accent-burgundy" />
          <span className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Wekelijks herhalen</span>
        </label>
        <p className="mt-1.5 text-xs text-ink-500">
          Voor een vaste shift — we maken één aanvraag per keer (max 12). Vul de frequentie en tot wanneer; alleen
          actief als je hierboven aanvinkt.
        </p>
        <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="Frequentie">
            <select name="repeatFreq" defaultValue="weekly" className={fieldClass}>
              <option value="weekly">Elke week</option>
              <option value="biweekly">Om de week</option>
            </select>
          </Field>
          <Field label="Herhaal tot">
            <input type="date" name="repeatUntil" min={today} className={fieldClass} />
          </Field>
        </div>
      </fieldset>

      {asks.orderNumber ? (
        <Field label="Jullie ordernummer (optioneel)">
          <input type="text" name="clientReference" autoComplete="off" className={fieldClass} />
          <span className="mt-1 block text-xs text-ink-700">Dit nummer komt op de factuur.</span>
        </Field>
      ) : null}

      <Field label="Tarief-indicatie (optioneel)">
        <input type="text" name="rateHint" placeholder="bijv. €35-40 per uur" className={`${fieldClass} placeholder-ink-500`} />
      </Field>

      <Field label="Opmerking — waar gaat het om?">
        <textarea
          name="notes"
          rows={4}
          placeholder="Wat voor avond, brigade-grootte, allergieën, voorkeur voor specifieke chef…"
          className={`${fieldClass} placeholder-ink-500`}
        />
      </Field>

      <SubmitButton className={btnClass}>Aanvraag indienen</SubmitButton>
    </AnswerForm>
  );
}

/** Times, break, address and the person to report to. Only the two times ask for an answer. */
function WhenAndWhere({ start }: { start: RequestStart }) {
  const [from, setFrom] = useState(start.startTime);
  const [to, setTo] = useState(start.endTime);
  const [noFrom, setNoFrom] = useState(false);
  const [noTo, setNoTo] = useState(false);
  const time = (name: string, label: string, value: string, set: (v: string) => void, unknown: boolean, setUnknown: (v: boolean) => void) => (
    <div>
      <Field label={`${label}${unknown ? "" : " *"}`}>
        <input
          type="time"
          name={name}
          value={unknown ? "" : value}
          onChange={(e) => set(e.target.value)}
          disabled={unknown}
          required={!unknown}
          className={`${fieldClass} disabled:bg-bg-gray`}
        />
      </Field>
      <div className="[&>label]:min-h-11">
        <Checkbox
          name={`${name}Unknown`}
          label={
            <span>
              <span className="sr-only">{label}: </span>Weet ik nog niet
            </span>
          }
          checked={unknown}
          onChange={(e) => setUnknown(e.target.checked)}
        />
      </div>
    </div>
  );
  return (
    <>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {time("startTime", "Begintijd", from, setFrom, noFrom, setNoFrom)}
        {time("endTime", "Eindtijd", to, setTo, noTo, setNoTo)}
        <Field label="Pauze in minuten">
          <input type="number" name="breakMinutes" min={0} max={240} defaultValue={start.breakMinutes} className={fieldClass} />
        </Field>
        <p role="status" className="text-sm text-ink-700 empty:hidden md:col-span-3">
          {!noFrom && !noTo && endsNextDay(from, to) ? `${from} – ${to} loopt door tot de volgende dag.` : null}
        </p>
      </div>
      <Field label="Adres waar de chef moet zijn">
        <input type="text" name="address" defaultValue={start.address} autoComplete="street-address" className={fieldClass} />
      </Field>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label="Bij wie meldt de chef zich?">
          <input type="text" name="onsiteContactName" placeholder="Naam" autoComplete="off" className={`${fieldClass} placeholder-ink-500`} />
        </Field>
        <Field label="Telefoon op de werkplek">
          <input type="tel" name="onsiteContactPhone" autoComplete="off" className={fieldClass} />
        </Field>
      </div>
    </>
  );
}
