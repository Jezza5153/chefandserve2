import { AnswerForm, type AnswerAction } from "@/components/forms/AnswerForm";
import { btnClass, FormField, Input, Select } from "@/components/forms/Fields";
import { DetailSection } from "@/components/ui/DetailShell";
import { periodInWords, SET_BY, type BookedShift, type SetPeriod } from "@/lib/domain/chef-availability";
import { formatDutchRange } from "@/lib/dutch-time";

/**
 * The days that are set for a chef, with who set them, and a form for the office. There is no field
 * for a reason on purpose: somebody would write there that a chef is ill.
 */
export function AvailabilityCard({
  periods,
  booked,
  today,
  setDays,
}: {
  periods: SetPeriod[];
  /** Shifts on blocked days that the chef already said yes to. */
  booked: BookedShift[];
  /** A Dutch day key. */
  today: string;
  setDays: AnswerAction;
}) {
  return (
    <DetailSection title="Beschikbaarheid">
      {periods.length === 0 ? (
        <p className="text-sm text-ink-600">Er is nog niets ingevuld. We weten dus niet of deze chef kan.</p>
      ) : (
        <ul className="space-y-1.5 text-sm text-ink-700">
          {periods.map(({ from, to, available, source }) => (
            <li key={from}>
              {periodInWords(from, to)}:{" "}
              <strong className="font-medium text-ink-900">{available ? "kan werken" : "kan niet werken"}</strong> ({SET_BY[source]})
            </li>
          ))}
        </ul>
      )}
      {booked.length > 0 ? (
        <div className="mt-3 rounded border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <p>Staat op zulke dagen al ingepland. Blokkeren haalt de chef daar niet af:</p>
          <ul className="mt-1 list-disc pl-5">
            {booked.map((shift) => (
              <li key={shift.shiftId}>
                {shift.client}, {formatDutchRange(shift.startsAt, shift.endsAt)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <h3 className="mt-6 font-serif text-base text-ink-900">Dagen invullen voor deze chef</h3>
      <p className="mt-1 text-sm text-ink-600">
        De chef ziet in de eigen kalender dat het kantoor dit heeft gezet. Er gaat geen bericht uit.
      </p>
      <AnswerForm action={setDays} className="mt-3 grid gap-3 md:grid-cols-3">
        <FormField label="Eerste dag" htmlFor="days-from" required>
          <Input id="days-from" name="from" type="date" min={today} required />
        </FormField>
        <FormField label="Laatste dag" htmlFor="days-to" hint="Leeg: alleen de eerste dag.">
          <Input id="days-to" name="to" type="date" min={today} />
        </FormField>
        <FormField label="Wat wil je doen?" htmlFor="days-state" required>
          <Select id="days-state" name="state" defaultValue="blocked">
            <option value="blocked">Kan niet werken</option>
            <option value="free">Dagen weer vrijgeven</option>
          </Select>
        </FormField>
        <div className="md:col-span-3">
          <button type="submit" className={btnClass}>
            Dagen opslaan
          </button>
        </div>
      </AnswerForm>
    </DetailSection>
  );
}
