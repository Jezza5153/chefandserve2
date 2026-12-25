"use client";

import { useActionState, useState, type ReactNode } from "react";

import { noAnswer } from "@/components/forms/AnswerForm";
import { btnSecondaryClass, Textarea } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import type { ReadAnswer } from "../_read-actions";

type FilledIn = Extract<ReadAnswer, { ok: true }>;
/** After a message that cannot be read, everything stays as it was. */
type Shown = { filled: FilledIn | null; turn: number; problem: string | null };
const NOTHING_READ: Shown = { filled: null, turn: 0, problem: null };

/**
 * A message above the form for a new shift. "Vul in" has it read and puts the form that comes back in
 * the place of the one below. The message stays where it is, to check against. Nothing is read
 * before somebody presses.
 */
export function PasteMessage({
  read,
  mail,
  children,
}: {
  /** Left out: reading is switched off. */
  read?: (data: FormData) => Promise<ReadAnswer>;
  /** A mail that came in, instead of a field to paste in. */
  mail?: { id: string; about: string; text: string | null };
  /** The form as it is without a message. */
  children: ReactNode;
}) {
  const [typed, setTyped] = useState("");
  const [{ filled, turn, problem }, send] = useActionState(async (was: Shown, data: FormData): Promise<Shown> => {
    const answer = await read!(data).catch((e): ReadAnswer => ({ ok: false, problem: noAnswer(e) }));
    return answer.ok ? { filled: answer, turn: was.turn + 1, problem: null } : { ...was, problem: answer.problem };
  }, NOTHING_READ);

  return (
    <>
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5 text-sm text-ink-900">
        <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">{mail ? "Het bericht" : "Plak een bericht"}</h2>
        {mail ? (
          <>
            <p className="mt-2 font-medium [overflow-wrap:anywhere]">{mail.about}</p>
            {/* Text of the sender: plain text, never HTML. */}
            <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded border border-ink-100 bg-ink-50/50 p-3 font-sans">
              {mail.text ?? "Geen tekst beschikbaar. Open de mail in je mailbox voor de inhoud."}
            </pre>
          </>
        ) : null}
        {read ? (
          <form action={send} className="mt-3 space-y-3">
            {mail ? (
              <input type="hidden" name="mail" value={mail.id} />
            ) : (
              <Textarea
                name="message"
                aria-label="Bericht van de klant"
                rows={4}
                required
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder="Een mail of appje waarin een klant om personeel vraagt"
              />
            )}
            <p className="text-xs text-ink-600">
              De assistent leest dag, tijden, functie en plaats eruit. Er wordt niets opgeslagen of verstuurd. Wat je hieronder al had ingevuld,
              wordt vervangen.
            </p>
            <SubmitButton className={btnSecondaryClass} busyText="Leest het bericht…">
              Vul in
            </SubmitButton>
          </form>
        ) : (
          <p className="mt-3 text-ink-700">Automatisch invullen staat uit. Vul de velden zelf in.</p>
        )}
      </section>
      {problem ? (
        <p role="alert" className="mt-4 rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-ink-900">
          {problem}
        </p>
      ) : null}
      {filled ? <Filled key={turn} answer={filled} /> : children}
    </>
  );
}

/** What was read, and the form of one shift at a time. */
export function Filled({ answer: { said, forms } }: { answer: FilledIn }) {
  const [chosen, choose] = useState(0);
  return (
    <>
      <p role="status" className="mt-4 rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-ink-900">
        {said}
      </p>
      {forms.length > 1 ? (
        <div role="group" aria-label="Diensten in dit bericht" className="mt-4 flex flex-wrap gap-2">
          {forms.map(({ day }, i) => (
            <button
              key={i}
              type="button"
              aria-pressed={i === chosen}
              onClick={() => choose(i)}
              className={`min-h-11 rounded-full border px-4 py-1.5 text-sm ${i === chosen ? "border-burgundy bg-burgundy text-white" : "border-ink-200 bg-white text-ink-700"}`}
            >
              {i + 1}. {day}
            </button>
          ))}
        </div>
      ) : null}
      {/* All of them stay, so what was typed in one is still there after a look at another. */}
      {forms.map(({ form }, i) => (
        <div key={i} hidden={i !== chosen}>
          {form}
        </div>
      ))}
    </>
  );
}
