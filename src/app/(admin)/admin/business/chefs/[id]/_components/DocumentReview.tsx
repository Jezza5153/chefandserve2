import { AnswerForm, type AnswerAction } from "@/components/forms/AnswerForm";
import { btnClass, btnSecondaryClass, fieldClass, FormField } from "@/components/forms/Fields";
import type { ChefDocumentListItem } from "@/lib/domain/chef-documents";
import { ID_COPIES, paperState, REFUSALS } from "@/lib/domain/chef-papers";
import { amsterdamDayKey, formatDutchDay } from "@/lib/dutch-time";

type Actions = {
  approveDocument: AnswerAction;
  refuseDocument: AnswerAction;
  reopenDocument: AnswerAction;
};

const TONE = {
  open: "text-amber-800",
  approved: "text-emerald-700",
  refused: "text-red-700",
  expired: "text-red-700",
};

/** Where a document stands, in words. */
export function DocumentState({ doc }: { doc: ChefDocumentListItem }) {
  const state = paperState(doc, amsterdamDayKey(new Date()));
  const until = doc.expiresAt ? formatDutchDay(doc.expiresAt, { dateStyle: "long" }) : null;
  const words = {
    open: "Te controleren",
    approved: `Goedgekeurd${doc.verifiedByName ? ` door ${doc.verifiedByName}` : ""}${until ? `, geldig tot en met ${until}` : ", geen einddatum"}`,
    refused: `Afgekeurd${doc.rejectionReason ? `: ${doc.rejectionReason}` : ""}`,
    expired: `Verlopen${until ? ` na ${until}` : ""}`,
  };
  return <p className={`text-xs ${TONE[state]}`}>{words[state]}</p>;
}

/** Approve with a date, refuse with a reason, or take a judgement back. The actions live in page.tsx. */
export function DocumentReview({ doc, approveDocument, refuseDocument, reopenDocument }: { doc: ChefDocumentListItem } & Actions) {
  const id = <input type="hidden" name="documentId" value={doc.id} />;
  if (doc.status !== "uploaded" && doc.status !== "needs_review") {
    return (
      <AnswerForm action={reopenDocument} className="mt-2 space-y-2">
        {id}
        <button type="submit" className="min-h-11 text-xs text-ink-500 underline underline-offset-4 hover:text-burgundy">
          Opnieuw controleren
        </button>
      </AnswerForm>
    );
  }
  const isIdCopy = ID_COPIES.includes(doc.type);
  return (
    <details className="mt-2">
      <summary className="flex min-h-11 cursor-pointer items-center font-ui text-[11px] font-medium uppercase tracking-[0.15em] text-burgundy hover:underline">
        Goedkeuren of afkeuren
      </summary>
      <div className="mt-2 grid gap-5 md:grid-cols-2">
        <AnswerForm action={approveDocument} className="space-y-3">
          {id}
          <FormField
            label="Geldig tot en met"
            htmlFor={`until-${doc.id}`}
            required={isIdCopy}
            hint="De laatste dag waarop het document geldig is, zoals het erop staat."
          >
            <input id={`until-${doc.id}`} type="date" name="validUntil" className={fieldClass} />
          </FormField>
          {isIdCopy ? null : (
            <label className="flex min-h-11 items-center gap-2 text-sm text-ink-700">
              <input type="checkbox" name="noEnd" className="accent-burgundy" /> Geen einddatum
            </label>
          )}
          <button type="submit" className={btnClass}>
            Goedkeuren
          </button>
        </AnswerForm>
        <AnswerForm action={refuseDocument} className="space-y-3">
          {id}
          <FormField label="Waarom niet?" htmlFor={`why-${doc.id}`} required>
            <select id={`why-${doc.id}`} name="why" defaultValue="" className={fieldClass}>
              <option value="">Kies een reden</option>
              {Object.entries(REFUSALS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </FormField>
          <FormField
            label="Uitleg"
            htmlFor={`explanation-${doc.id}`}
            hint="Zet hier geen BSN of andere persoonsgegevens in."
          >
            <textarea id={`explanation-${doc.id}`} name="explanation" rows={2} maxLength={300} className={fieldClass} />
          </FormField>
          <button type="submit" className={btnSecondaryClass}>
            Afkeuren
          </button>
        </AnswerForm>
      </div>
    </details>
  );
}
