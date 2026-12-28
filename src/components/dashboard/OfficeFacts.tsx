/**
 * "Afspraken van kantoor": rules for one chef at one client, and facts about one of them. The same
 * lines on the page of the chef, of the client and on "Wat ik weet". Needs no assistant.
 */
import { asc, isNull } from "drizzle-orm";
import Link from "next/link";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass, btnSecondaryClass, FormField, Input, Select } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { db } from "@/lib/db/client";
import { chefs, clients } from "@/lib/db/schema";
import { listFacts, MAX_FACT_CHARS, plannedTogether, RULE_TEXT, type By, type FactRow } from "@/lib/domain/facts";
import { amsterdamDayKey } from "@/lib/dutch-time";

import { factDay, type FactPage } from "./fact-words";
import { saveOfficeFact, withdrawOfficeFact } from "./people-actions";

const LINK = "text-burgundy underline-offset-4 hover:underline";
const FOLD = "inline-block cursor-pointer py-1 text-xs text-ink-600 hover:text-burgundy";

export type Choice = { id: string; name: string };
/** Everybody somebody can pick from, by name. */
export const chefChoices = (): Promise<Choice[]> =>
  db.select({ id: chefs.id, name: chefs.fullName }).from(chefs).where(isNull(chefs.deletedAt)).orderBy(asc(chefs.fullName), asc(chefs.id));
export const clientChoices = (): Promise<Choice[]> =>
  db.select({ id: clients.id, name: clients.companyName }).from(clients).where(isNull(clients.deletedAt)).orderBy(asc(clients.companyName), asc(clients.id));

export const RuleOptions = () => (
  <>
    {Object.entries(RULE_TEXT).map(([effect, text]) => (
      <option key={effect} value={effect}>
        {text}
      </option>
    ))}
  </>
);

function whoAndUntil({ saidBy, decidedBy, decidedAt, validUntil, ended }: FactRow): string {
  const who = [saidBy ?? "onbekend wie", decidedAt && factDay(decidedAt)].filter(Boolean).join(", ");
  const yes = decidedBy && decidedBy !== saidBy ? `, akkoord door ${decidedBy}` : "";
  const until = !validUntil ? "geen einddatum" : ended ? `gold tot en met ${factDay(validUntil)}` : `geldt tot en met ${factDay(validUntil)}`;
  return `${who}${yes} · ${until}`;
}

/** `page` and `id`: where the list stands, so that page shows the change. */
export async function FactList({ facts, page, id = "" }: { facts: FactRow[]; page: FactPage; id?: string }) {
  const where = (fact: FactRow) => (
    <>
      <input type="hidden" name="page" value={page} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="fact" value={fact.id} />
    </>
  );
  const rows = await Promise.all(
    facts.map(async (fact) => {
      const stops = fact.kind === "rule" && fact.effect !== "boost" && !fact.ended;
      const planned = stops ? await plannedTogether({ chefId: fact.chef!.id, clientId: fact.client!.id, until: fact.validUntil }) : [];
      return { fact, planned: planned.map((shift) => shift.line) };
    }),
  );

  return (
    <ul className="mt-2 divide-y divide-ink-100">
      {rows.map(({ fact, planned }) => {
        const rule = fact.effect && RULE_TEXT[fact.effect];
        const about = [
          page !== "chef" && fact.chef ? <Link key="chef" href={`/admin/business/chefs/${fact.chef.id}`} className={LINK}>{fact.chef.name}</Link> : null,
          page !== "client" && fact.client ? (
            // Not everybody who sees a rule can open the client.
            page === "mine" ? <Link key="client" href={`/admin/business/clients/${fact.client.id}`} className={LINK}>{fact.client.name}</Link> : <span key="client">{fact.client.name}</span>
          ) : null,
        ].filter((name) => name !== null);
        return (
          <li key={fact.id} className={`py-3 ${fact.ended ? "text-ink-500" : "text-ink-900"}`}>
            {about.length > 0 || rule ? (
              <p className="text-sm font-medium">
                {about.length === 2 ? <>{about[0]} bij {about[1]}</> : about[0]}
                {about.length > 0 && rule ? ": " : null}
                {rule}
              </p>
            ) : null}
            {fact.statement !== rule ? <p className="break-words text-sm">{fact.statement}</p> : null}
            <p className="text-xs text-ink-600">{whoAndUntil(fact)}</p>
            {planned.length > 0 ? (
              <div className="mt-1 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-ink-900">
                <p className="font-medium">Staat nu nog gepland:</p>
                <ul className="list-disc pl-4">
                  {planned.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {fact.mayChange ? (
              <div className="mt-1 flex flex-wrap items-start gap-x-4">
                {fact.ended || fact.askAgain ? (
                  <AnswerForm action={saveOfficeFact} className="flex flex-wrap items-center gap-2">
                    {where(fact)}
                    <input type="hidden" name="text" value={fact.statement} />
                    <span className="text-xs text-ink-700">{fact.ended ? "Geldt dit nog?" : "Dit staat er al een jaar. Klopt het nog?"}</span>
                    <SubmitButton aria-label={`Klopt nog: ${fact.statement}`} className="rounded-full border border-ink-200 px-3 font-ui text-xs font-medium text-ink-700 hover:bg-ink-50">
                      Klopt nog
                    </SubmitButton>
                  </AnswerForm>
                ) : null}
                <details>
                  <summary className={FOLD}>Aanpassen</summary>
                  <AnswerForm action={saveOfficeFact} className="my-2 grid gap-3 sm:grid-cols-2">
                    {where(fact)}
                    {rule ? (
                      <FormField label="Wat geldt er?" htmlFor={`effect-${fact.id}`}>
                        <Select name="effect" id={`effect-${fact.id}`} defaultValue={fact.effect ?? undefined}>
                          <RuleOptions />
                        </Select>
                      </FormField>
                    ) : null}
                    <FormField label={rule ? "Waarom (mag leeg)" : "Wat moet onthouden worden?"} htmlFor={`text-${fact.id}`}>
                      <Input id={`text-${fact.id}`} name="text" required={!rule} maxLength={MAX_FACT_CHARS} defaultValue={fact.statement === rule ? "" : fact.statement} />
                    </FormField>
                    <FormField label="Tot en met (mag leeg)" htmlFor={`until-${fact.id}`}>
                      <Input id={`until-${fact.id}`} type="date" name="until" min={amsterdamDayKey(new Date())} defaultValue={fact.ended ? "" : (fact.validUntil ?? "")} />
                    </FormField>
                    <SubmitButton className={`${btnSecondaryClass} self-end justify-self-start`}>Bewaar</SubmitButton>
                  </AnswerForm>
                </details>
                <details>
                  <summary className={FOLD}>Weghalen</summary>
                  <AnswerForm action={withdrawOfficeFact} className="my-2 flex flex-wrap items-center gap-3">
                    {where(fact)}
                    <span className="text-xs text-ink-700">
                      {rule ? "Dan geldt er niets meer. Een afspraak van ervoor komt niet vanzelf terug." : "Dan telt dit niet meer."}
                    </span>
                    <SubmitButton className="rounded-full border border-burgundy/40 px-4 font-ui text-xs font-medium text-burgundy hover:bg-burgundy/5">
                      Ja, haal weg
                    </SubmitButton>
                  </AnswerForm>
                </details>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

const OF_CHEF = {
  other: "Bij welke klant?",
  until: "Leeg laten mag: 'Niet meer' blijft staan, de rest geldt een half jaar.",
};
const OF_CLIENT = {
  other: "Welke chef?",
  until: "Leeg laten mag: 'Niet meer' en wat alleen over deze klant gaat blijven staan, de rest geldt een half jaar.",
};

export async function OfficeFacts({ page, id, by }: { page: "chef" | "client"; id: string; by: By }) {
  const words = page === "chef" ? OF_CHEF : OF_CLIENT;
  const facts = await listFacts({ ...(page === "chef" ? { chefId: id } : { clientId: id }), withEnded: true }, by);
  const rules = facts.filter((fact) => fact.kind === "rule");
  const mayRule = by.rights.has("shifts.write") && by.rights.has("chefs.write");
  // Who plans picks a client for a shift from the same names.
  const others = mayRule ? await (page === "chef" ? clientChoices() : chefChoices()) : [];
  const newest = facts.reduce((last, fact) => Math.max(last, (fact.decidedAt ?? fact.createdAt).getTime()), 0);

  return (
    <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
      <h2 className="font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy">Afspraken van kantoor</h2>
      <p className="mt-1 text-xs text-ink-500">Alleen voor kantoor: chefs en klanten lezen dit niet, en niemand krijgt er bericht van.</p>

      {facts.length === 0 ? <p className="mt-3 text-sm text-ink-600">Er is nog niets afgesproken.</p> : null}
      {rules.length > 0 ? <FactList facts={rules} page={page} id={id} /> : null}
      {facts.length > rules.length ? (
        <>
          <h3 className="mt-4 text-sm font-medium text-ink-900">Goed om te weten</h3>
          <p className="text-xs text-ink-600">Het programma houdt hier niet vanzelf rekening mee.</p>
          <FactList facts={facts.filter((fact) => fact.kind !== "rule")} page={page} id={id} />
        </>
      ) : null}

      <details className="mt-3">
        <summary className="cursor-pointer py-1 text-sm font-medium text-burgundy hover:underline">Iets vastleggen</summary>
        {/* A new line gives the form another key, so it is empty for the next one. */}
        <AnswerForm key={newest} action={saveOfficeFact} className="mt-2 grid gap-3 sm:grid-cols-2">
          <input type="hidden" name="page" value={page} />
          <input type="hidden" name="id" value={id} />
          <FormField label="Wat geldt er?" htmlFor="fact-effect" required>
            <Select name="effect" id="fact-effect" required defaultValue={mayRule ? "" : "fact"}>
              {mayRule ? (
                <>
                  <option value="">Kies</option>
                  <RuleOptions />
                </>
              ) : null}
              <option value="fact">Iets anders om te weten</option>
            </Select>
          </FormField>
          {others.length > 0 ? (
            <FormField label={words.other} htmlFor="fact-other">
              <Select name="other" id="fact-other" defaultValue="">
                <option value="">Kies, of laat leeg bij iets anders</option>
                {others.map((other) => (
                  <option key={other.id} value={other.id}>
                    {other.name}
                  </option>
                ))}
              </Select>
            </FormField>
          ) : null}
          <FormField label="Waarom, of wat moet kantoor weten?" htmlFor="fact-text">
            <Input id="fact-text" name="text" maxLength={MAX_FACT_CHARS} />
          </FormField>
          <FormField label="Tot en met" htmlFor="fact-until" hint={words.until}>
            <Input id="fact-until" type="date" name="until" min={amsterdamDayKey(new Date())} />
          </FormField>
          <SubmitButton className={`${btnClass} col-span-full justify-self-start`}>Leg vast</SubmitButton>
        </AnswerForm>
      </details>
    </section>
  );
}
