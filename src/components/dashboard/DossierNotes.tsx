/**
 * "Notities" on the page of a chef or client: what the office wrote down and what came over from the old
 * system, one line per note, with who and when. Only for the office.
 */
import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass, FormField, Input, Textarea } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { MAX_NOTE_CHARS, type DossierNote } from "@/lib/domain/dossier-notes";
import { amsterdamDayKey } from "@/lib/dutch-time";

import { factDay } from "./fact-words";
import { addNote, removeNote } from "./people-actions";

/** So many stand open; the rest is one click away. */
const SHOWN = 10;

function whoAndWhen({ notedOn, author, source, createdAt }: DossierNote): string {
  const old = source === "old_system";
  const day = notedOn ? factDay(notedOn) : old ? "datum onbekend (uit de oude notities)" : "datum onbekend";
  const written = factDay(amsterdamDayKey(createdAt));
  return [
    day,
    author ?? "schrijver onbekend",
    // Somebody can write down today what was said last week.
    old ? (notedOn ? "oud systeem" : null) : written === day ? null : `opgeschreven op ${written}`,
  ].filter(Boolean).join(", ");
}

export function DossierNotes({ page, id, notes }: { page: "chef" | "client"; id: string; notes: DossierNote[] }) {
  const today = amsterdamDayKey(new Date());
  const dated = notes.filter((note) => note.notedOn);
  const undated = notes.filter((note) => !note.notedOn);
  const newest = notes.reduce((last, note) => Math.max(last, note.createdAt.getTime()), 0);
  const where = (
    <>
      <input type="hidden" name="page" value={page} />
      <input type="hidden" name="id" value={id} />
    </>
  );

  const list = (some: DossierNote[]) => (
    <ul className="mt-2 divide-y divide-ink-100">
      {some.map((note) => (
        <li key={note.id} className="py-3">
          <p className="text-xs text-ink-600">{whoAndWhen(note)}</p>
          <p className="mt-1 whitespace-pre-line break-words text-sm leading-relaxed text-ink-900">{note.body}</p>
          {note.inField ? (
            <p className="mt-1 text-xs text-ink-600">Dit staat in het veld &apos;Notities&apos; bij de gegevens op deze pagina. Wijzig het daar, of haal het daar weg.</p>
          ) : null}
          {note.source === "office" && !note.inField ? (
            <details className="mt-1">
              <summary className="inline-block cursor-pointer py-1 text-xs text-ink-600 hover:text-burgundy">Weghalen</summary>
              <AnswerForm action={removeNote} className="mt-1 flex flex-wrap items-center gap-3">
                {where}
                <input type="hidden" name="note" value={note.id} />
                <span className="text-xs text-ink-700">Weg is weg. Zeker weten?</span>
                <SubmitButton className="rounded-full border border-burgundy/40 px-4 font-ui text-xs font-medium text-burgundy hover:bg-burgundy/5">
                  Ja, haal weg
                </SubmitButton>
              </AnswerForm>
            </details>
          ) : null}
        </li>
      ))}
    </ul>
  );
  const folded = (some: DossierNote[]) => (
    <>
      {some.length > 0 ? list(some.slice(0, SHOWN)) : null}
      {some.length > SHOWN ? (
        <details>
          <summary className="cursor-pointer py-1 text-sm text-ink-700 hover:text-burgundy">Toon ook de andere {some.length - SHOWN}</summary>
          {list(some.slice(SHOWN))}
        </details>
      ) : null}
    </>
  );

  return (
    <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
      <h2 className="font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy">Notities</h2>
      <p className="mt-1 text-xs text-ink-500">
        Alleen voor kantoor: chefs en klanten lezen dit niet. Schrijf niets op over gezondheid, geloof of afkomst.
      </p>

      {/* A new note gives the form another key, so it is empty for the next one. */}
      <AnswerForm key={newest} action={addNote} className="mt-3 grid gap-3">
        {where}
        <FormField label="Nieuwe notitie" htmlFor="note-body" required>
          <Textarea id="note-body" name="body" rows={3} required maxLength={MAX_NOTE_CHARS} />
        </FormField>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <FormField label="Van welke dag" htmlFor="note-day">
            <Input id="note-day" type="date" name="notedOn" defaultValue={today} max={today} />
          </FormField>
          <SubmitButton className={btnClass}>Zet erbij</SubmitButton>
        </div>
      </AnswerForm>

      {notes.length === 0 ? <p className="mt-4 text-sm text-ink-600">Hier staat nog geen losse notitie.</p> : null}
      {folded(dated)}
      {undated.length > 0 ? (
        <>
          <h3 className="mt-4 text-sm font-medium text-ink-900">Zonder datum</h3>
          {folded(undated)}
        </>
      ) : null}
    </section>
  );
}
