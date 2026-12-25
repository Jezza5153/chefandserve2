"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";

import { AnswerForm, type AnswerAction } from "@/components/forms/AnswerForm";
import { fieldClass, MoneyInput } from "@/components/forms/Fields";

/**
 * Hours-ops admin controls (change / correct after approval / void) for one shift_hours row.
 *
 * Mirrors AdminRejectForm's collapse pattern + the page's existing button
 * styling. The "use server" actions live in page.tsx and are passed in as
 * props. Which controls render is decided by the page (status gating); this
 * component just shows whatever it's handed.
 */
type Figures = {
  startedAtLocal: string;
  endedAtLocal: string;
  breakMinutes: number;
  chefRateCents: number;
  clientRateCents: number;
};

const FIELD_LABEL = "mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500";
const OPEN_BUTTON =
  "rounded-full border border-ink-200 bg-white px-6 py-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-700 hover:bg-bg-gray";
const SAVE_BUTTON =
  "rounded-full bg-burgundy px-5 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900 disabled:opacity-50";
const SECOND_BUTTON =
  "rounded-full border border-ink-200 bg-white px-5 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-700 hover:bg-bg-gray disabled:opacity-50";

/** What was worked and at which rates: the same fields before and after the approval. */
function FigureFields({ startedAtLocal, endedAtLocal, breakMinutes, chefRateCents, clientRateCents }: Figures) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <label className="block">
        <span className={FIELD_LABEL}>Begin</span>
        <input type="datetime-local" name="startedAt" required defaultValue={startedAtLocal} className={fieldClass} />
      </label>
      <label className="block">
        <span className={FIELD_LABEL}>Einde</span>
        <input type="datetime-local" name="endedAt" required defaultValue={endedAtLocal} className={fieldClass} />
      </label>
      <label className="block">
        <span className={FIELD_LABEL}>Pauze (minuten)</span>
        <input name="breakMinutes" inputMode="numeric" defaultValue={breakMinutes} className={fieldClass} />
      </label>
      <div />
      <label className="block">
        <span className={FIELD_LABEL}>Cheftarief per uur in euro</span>
        <MoneyInput name="chefRateEur" cents={chefRateCents || null} placeholder="42,50" />
      </label>
      <label className="block">
        <span className={FIELD_LABEL}>Klanttarief per uur in euro</span>
        <MoneyInput name="clientRateEur" cents={clientRateCents || null} placeholder="42,50" />
      </label>
    </div>
  );
}

export function HoursCorrectForm({
  hoursId,
  editAction,
  adminNotes,
  signedByClient,
  ...figures
}: Figures & {
  hoursId: string;
  editAction: AnswerAction;
  adminNotes: string;
  /** The client signed for these numbers, so a change needs the client again. */
  signedByClient: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={OPEN_BUTTON}>
        Uren corrigeren
      </button>
    );
  }
  return (
    <AnswerForm action={editAction} className="max-w-xl space-y-4">
      <input type="hidden" name="hoursId" value={hoursId} />
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Uren corrigeren
      </p>
      <FigureFields {...figures} />
      <label className="block">
        <span className={FIELD_LABEL}>Reden (voor het kantoor)</span>
        <input name="reason" required minLength={3} maxLength={1000} className={fieldClass} />
      </label>
      <label className="block">
        <span className={FIELD_LABEL}>Interne notitie (optioneel)</span>
        <textarea
          name="adminNotes"
          rows={3}
          defaultValue={adminNotes}
          placeholder="Bijv. ‘Chef werkte 30 min langer — gecorrigeerd na overleg.’"
          className={`${fieldClass} placeholder-ink-500`}
        />
      </label>
      {signedByClient ? <SignedFields /> : null}
      <p className="text-xs text-ink-500">
        Het totaal aantal gewerkte minuten wordt automatisch herberekend. Een tarief dat je leeg laat,
        verandert niet.
      </p>
      <div className="flex gap-2">
        <button type="submit" className={SAVE_BUTTON}>
          Correctie opslaan
        </button>
        <button type="button" onClick={() => setOpen(false)} className={SECOND_BUTTON}>
          Annuleer
        </button>
      </div>
    </AnswerForm>
  );
}

/** The client did not sign, so somebody of the office says why it is right after all. */
export function HoursFinalizeForm({ hoursId, finalizeAction }: { hoursId: string; finalizeAction: AnswerAction }) {
  return (
    <AnswerForm action={finalizeAction} className="max-w-xl space-y-3">
      <input type="hidden" name="hoursId" value={hoursId} />
      <label className="block">
        <span className={FIELD_LABEL}>Waarom zonder handtekening van de klant?</span>
        <input
          name="reason"
          required
          minLength={5}
          maxLength={1000}
          placeholder="Bijv. ‘Bedrijfsleider gaf telefonisch akkoord.’"
          className={`${fieldClass} placeholder-ink-500`}
        />
      </label>
      <button
        type="submit"
        className="rounded-full bg-emerald-600 px-6 py-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-emerald-700"
      >
        ✓ Goedkeuren zonder handtekening
      </button>
      <p className="text-xs text-ink-500">
        Payroll, meldingen en mails gaan net als bij een normale goedkeuring. De reden blijft bij de uren staan.
      </p>
    </AnswerForm>
  );
}

function SignedFields() {
  return (
    <fieldset className="space-y-2 rounded border border-amber-300 bg-amber-50/60 p-3 text-sm text-ink-700">
      <legend className="px-1 font-medium text-ink-900">De klant heeft al getekend</legend>
      <p>
        Dit geldt als je de tijden, de pauze of het klanttarief verandert. Vul je alleen een tarief in dat
        ontbrak, of verander je het cheftarief, dan blijft de handtekening staan.
      </p>
      <label className="flex items-baseline gap-2">
        <input type="radio" name="signed" value="again" defaultChecked />
        <span>Opnieuw laten tekenen. De klant krijgt daar bericht van.</span>
      </label>
      <div>
        <input id="client-agreed" type="radio" name="signed" value="agreed" className="peer mr-2" />
        <label htmlFor="client-agreed">Klant is akkoord. De handtekening blijft staan.</label>
        <div className="mt-2 hidden gap-3 peer-checked:grid sm:grid-cols-2">
          <label className="block">
            <span className={FIELD_LABEL}>Wie is akkoord</span>
            <input name="agreedBy" className={fieldClass} />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>Op welke dag</span>
            <input type="date" name="agreedOn" className={fieldClass} />
          </label>
        </div>
      </div>
    </fieldset>
  );
}

/** What came of the last press in `ApprovedHoursForm`. */
export type CorrectionAnswer = {
  error: string | null;
  /** What the change does, worked out on the server. */
  preview: {
    rows: { label: string; was: string; becomes: string }[];
    notes: string[];
    /** Sent back with "Leg vast": nothing else than what stood here is saved. */
    chefDeltaCents: number;
    clientDeltaCents: number;
  } | null;
} | null;

export type CorrectionAction = (previous: CorrectionAnswer, formData: FormData) => Promise<CorrectionAnswer>;

/** Approved hours: first work out what a change does, then record it. */
export function ApprovedHoursForm({
  hoursId,
  correctAction,
  basedOn,
  whoHears,
  ...figures
}: Figures & {
  hoursId: string;
  correctAction: CorrectionAction;
  /** Which messages go out by themselves, in a sentence for the office. */
  whoHears: string;
  /** The last correction this screen knows. */
  basedOn: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [answer, send, busy] = useActionState(correctAction, null);
  // After a change in the fields the amounts on the screen are no longer those of the change.
  const [outdated, setOutdated] = useState(false);

  // React empties a form after its action, so it is sent from here, with the button that was pressed.
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const typed = new FormData(e.currentTarget);
    const pressed = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    typed.set("step", pressed?.value || "preview");
    setOutdated(false);
    startTransition(() => send(typed));
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={OPEN_BUTTON}>
        Goedgekeurde uren corrigeren
      </button>
    );
  }
  const preview = outdated ? null : (answer?.preview ?? null);
  return (
    <form action={send} onSubmit={submit} className="max-w-xl space-y-4">
      <input type="hidden" name="hoursId" value={hoursId} />
      <input type="hidden" name="basedOn" value={basedOn ?? ""} />
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        Goedgekeurde uren corrigeren
      </p>
      <p className="text-sm text-ink-700">
        De goedgekeurde uren blijven staan. Wij leggen het verschil vast, met jouw naam en de reden. Een
        payroll-batch of factuur die er al is, verandert niet: het verschil gaat mee met de volgende.
      </p>
      <div className="space-y-4" onChange={() => setOutdated(true)}>
        <FigureFields {...figures} />
        <label className="flex items-baseline gap-2 text-sm text-ink-700">
          <input type="checkbox" name="notWorked" />
          <span>Er is niet gewerkt: zet deze uren op nul</span>
        </label>
      </div>
      <label className="block">
        <span className={FIELD_LABEL}>Reden (voor het kantoor)</span>
        <textarea name="reason" rows={2} maxLength={1000} className={fieldClass} />
      </label>

      {answer?.error && !busy ? (
        <p role="alert" className="rounded border border-burgundy/30 bg-burgundy/5 px-4 py-2 text-sm text-burgundy">
          {answer.error}
        </p>
      ) : null}
      {preview ? <CorrectionPreviewTable {...preview} /> : null}

      <p className="text-sm text-ink-700">{whoHears}</p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" name="step" value="preview" disabled={busy} className={preview ? SECOND_BUTTON : SAVE_BUTTON}>
          Reken uit
        </button>
        {preview ? (
          <button type="submit" name="step" value="save" disabled={busy} className={SAVE_BUTTON}>
            Leg vast
          </button>
        ) : null}
        <button type="button" onClick={() => setOpen(false)} className={SECOND_BUTTON}>
          Annuleer
        </button>
      </div>
    </form>
  );
}

export function CorrectionPreviewTable({
  rows,
  notes,
  chefDeltaCents,
  clientDeltaCents,
}: NonNullable<NonNullable<CorrectionAnswer>["preview"]>) {
  return (
    <div className="rounded border border-ink-200 bg-white p-4 text-sm text-ink-700">
      <input type="hidden" name="seenChef" value={chefDeltaCents} />
      <input type="hidden" name="seenClient" value={clientDeltaCents} />
      <table className="w-full text-left">
        <thead>
          <tr className="font-ui text-[10px] uppercase tracking-[0.18em] text-ink-500">
            <th className="py-1 pr-3 font-medium">Bedragen excl. btw</th>
            <th className="py-1 pr-3 font-medium">Nu</th>
            <th className="py-1 font-medium">Wordt</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} className="border-t border-ink-100">
              <td className="py-1 pr-3">{r.label}</td>
              <td className="py-1 pr-3 font-mono">{r.was}</td>
              <td className="py-1 font-mono text-ink-900">{r.becomes}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="mt-3 space-y-1">
        {notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </div>
  );
}

export function HoursVoidForm({
  hoursId,
  voidAction,
}: {
  hoursId: string;
  voidAction: AnswerAction;
}) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-full border border-red-300 bg-white px-6 py-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-red-700 hover:bg-red-50"
      >
        Markeer als vervallen
      </button>
    );
  }
  return (
    <AnswerForm action={voidAction} className="max-w-md space-y-3">
      <input type="hidden" name="hoursId" value={hoursId} />
      <label className="block">
        <span className="mb-1 block font-ui text-[10px] uppercase tracking-[0.18em] text-red-700">
          Reden vervallen (min 3 tekens)
        </span>
        <input
          type="text"
          name="reason"
          required
          minLength={3}
          placeholder="Bijv. ‘No-show’ of ‘Shift geannuleerd na afronding.’"
          className={`${fieldClass} placeholder-ink-500`}
          autoFocus
        />
      </label>
      <p className="text-xs text-ink-500">
        Vervallen uren tellen niet mee voor uitbetaling of facturatie.
      </p>
      <div className="flex gap-2">
        <button
          type="submit"
          className="rounded-full bg-red-600 px-5 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-red-700"
        >
          Markeer als vervallen
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-full border border-ink-200 bg-white px-5 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-700 hover:bg-bg-gray"
        >
          Annuleer
        </button>
      </div>
    </AnswerForm>
  );
}
