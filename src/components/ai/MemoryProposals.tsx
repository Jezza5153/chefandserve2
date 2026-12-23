/**
 * "Klopt dit?": what the program found in the chats of this person. Nothing counts before a yes, and
 * with that yes somebody can put it in other words, or say which chef and client it is about.
 */
import { AnswerForm, type AnswerAction } from "@/components/forms/AnswerForm";
import { btnClass, btnSecondaryClass, FormField, Input, Select } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { RuleOptions, type Choice } from "@/components/dashboard/OfficeFacts";
import { factDay } from "@/components/dashboard/fact-words";
import { MAX_FACT_CHARS, RULE_TEXT, type FactRow } from "@/lib/domain/facts";

export function MemoryProposals({
  proposals,
  chefs,
  clients,
  answer,
}: {
  proposals: FactRow[];
  chefs: Choice[];
  clients: Choice[];
  answer: AnswerAction;
}) {
  const pick = (label: string, name: string, proposal: FactRow, choices: Choice[], chosen: string | undefined) => (
    <FormField label={label} htmlFor={`${name}-${proposal.id}`}>
      <Select name={name} id={`${name}-${proposal.id}`} defaultValue={chosen ?? ""}>
        <option value="">Niemand in het bijzonder</option>
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.name}
          </option>
        ))}
      </Select>
    </FormField>
  );

  return (
    <ul className="mt-2 divide-y divide-ink-100">
      {proposals.map((proposal) => {
        const about = [proposal.chef?.name, proposal.client?.name].filter(Boolean).join(" bij ");
        return (
          <li key={proposal.id} className="py-3">
            <p className="break-words text-sm text-ink-900">{proposal.statement}</p>
            <p className="text-xs text-ink-600">
              {[
                about || "nog niet gekoppeld aan een chef of klant",
                proposal.effect && `vaste regel: ${RULE_TEXT[proposal.effect].toLowerCase()}`,
                `gevonden op ${factDay(proposal.createdAt)}`,
              ].filter(Boolean).join(" · ")}
            </p>
            <div className="mt-2 flex flex-wrap items-start gap-2">
              <AnswerForm action={answer} className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2">
                <input type="hidden" name="proposal" value={proposal.id} />
                <input type="hidden" name="answer" value="yes" />
                <details className="col-span-full" open={!about}>
                  <summary className="inline-block cursor-pointer py-1 text-xs text-ink-600 hover:text-burgundy">
                    Over wie gaat dit, en klopt de zin?
                  </summary>
                  <div className="my-2 grid gap-3 sm:grid-cols-2">
                    {pick("Chef", "chefId", proposal, chefs, proposal.chef?.id)}
                    {pick("Klant", "clientId", proposal, clients, proposal.client?.id)}
                    <FormField label="Wat geldt er?" htmlFor={`effect-${proposal.id}`} hint="Een vaste regel gaat over één chef bij één klant.">
                      <Select name="effect" id={`effect-${proposal.id}`} defaultValue={proposal.effect ?? ""}>
                        <option value="">Alleen onthouden</option>
                        <RuleOptions />
                      </Select>
                    </FormField>
                    <FormField label="Zo onthouden" htmlFor={`text-${proposal.id}`} hint="Zonder chef en klant is het alleen voor jou.">
                      <Input id={`text-${proposal.id}`} name="text" maxLength={MAX_FACT_CHARS} defaultValue={proposal.statement} />
                    </FormField>
                  </div>
                </details>
                <SubmitButton className={`${btnClass} justify-self-start`}>Ja, onthoud</SubmitButton>
              </AnswerForm>
              <AnswerForm action={answer} className="self-end">
                <input type="hidden" name="proposal" value={proposal.id} />
                <input type="hidden" name="answer" value="no" />
                <SubmitButton aria-label={`Nee: ${proposal.statement}`} className={btnSecondaryClass}>
                  Nee
                </SubmitButton>
              </AnswerForm>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
