/**
 * /admin/assistant/geheugen, "Wat ik weet": what waits for an answer, what the office agreed and what
 * only this person wants. It works while the assistant is off: a rule is planning, and no model.
 */
import type { ReactNode } from "react";

import { MemoryProposals } from "@/components/ai/MemoryProposals";
import { chefChoices, clientChoices, FactList } from "@/components/dashboard/OfficeFacts";
import { DetailShell } from "@/components/ui/DetailShell";
import { listFacts } from "@/lib/domain/facts";
import { isImpersonating } from "@/lib/domain/impersonation";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";

import { answerProposal } from "./actions";

export const metadata = { title: "Wat ik weet", robots: { index: false } };
export const dynamic = "force-dynamic";

const PRIVATE = "Dit is privé. Je ziet het niet terwijl je meekijkt.";

export default async function WhatIKnowPage() {
  const session = await requirePermission("assistant", "use");
  const me = { userId: session.user.id, rights: await effectivePermissionKeys(session) };
  const lookingAlong = await isImpersonating();

  const standing = await listFacts({ withEnded: true }, me);
  const proposals = lookingAlong ? [] : await listFacts({ status: "proposed" }, me);
  const rules = standing.filter((fact) => fact.kind === "rule");
  const facts = standing.filter((fact) => fact.kind === "fact");
  const mine = lookingAlong ? [] : standing.filter((fact) => fact.kind === "preference");
  const [chefs, clients] = proposals.length > 0 ? [await chefChoices(), await clientChoices()] : [[], []];

  const section = (title: string, about: string, empty: string | null, list: ReactNode) => (
    <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
      <h2 className="font-serif text-lg text-ink-900">{title}</h2>
      <p className="mt-1 text-xs text-ink-600">{about}</p>
      {empty ? <p className="mt-3 text-sm text-ink-600">{empty}</p> : list}
    </section>
  );

  return (
    <DetailShell className="mx-auto max-w-3xl" backHref="/admin/assistant" backLabel="Assistent" eyebrow="Assistent" title="Wat ik weet">
      {section(
        "Voorstellen",
        "Gevonden in je gesprekken met de assistent. Alleen jij ziet ze, en er telt niets voordat jij ja zegt.",
        lookingAlong ? PRIVATE : proposals.length === 0 ? "Er wacht niets op je." : null,
        <>
          <p className="mt-3 text-sm font-medium text-ink-900">Klopt dit?</p>
          <MemoryProposals proposals={proposals} chefs={chefs} clients={clients} answer={answerProposal} />
        </>,
      )}
      {section(
        "Vaste regels",
        "Eén chef bij één klant. Een nieuwe regel leg je vast op de pagina van de chef of de klant. De laatste telt, ook als een collega hem maakte.",
        rules.length === 0 ? "Er is nog geen vaste regel." : null,
        <FactList facts={rules} page="mine" />,
      )}
      {section(
        "Over chefs en klanten",
        "Voor heel kantoor. Het programma houdt hier niet vanzelf rekening mee.",
        facts.length === 0 ? "Er is nog niets vastgelegd." : null,
        <FactList facts={facts} page="mine" />,
      )}
      {section(
        "Alleen voor mij",
        "Wat jij wilt dat de assistent bij jouw vragen weet. Een collega ziet dit niet.",
        lookingAlong ? PRIVATE : mine.length === 0 ? "Er staat nog niets op je eigen lijst." : null,
        <FactList facts={mine} page="mine" />,
      )}
    </DetailShell>
  );
}
