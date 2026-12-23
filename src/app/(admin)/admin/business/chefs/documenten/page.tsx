import Link from "next/link";
import type { ReactNode } from "react";

import { DetailSection, DetailShell } from "@/components/ui/DetailShell";
import { DOCUMENT_LABELS } from "@/lib/domain/chef-papers";
import { documentsRunningOut, documentsToCheck, SOON_DAYS, type DocumentRunningOut } from "@/lib/domain/documents-to-check";
import { formatDutchDay } from "@/lib/dutch-time";
import { requirePermission } from "@/lib/permissions";

export const metadata = { title: "Documenten te controleren" };
export const dynamic = "force-dynamic";

const inDays = (n: number) => `${n} ${n === 1 ? "dag" : "dagen"}`;
const day = (d: Date | string) => formatDutchDay(d, { day: "numeric", month: "long", year: "numeric" });

export default async function DocumentsPage() {
  await requirePermission("chefs", "write");
  const [toCheck, runningOut] = await Promise.all([documentsToCheck(), documentsRunningOut(30)]);
  // On its last day a document still counts.
  const soon = runningOut.filter((doc) => doc.daysLeft >= 0);
  const over = runningOut.filter((doc) => doc.daysLeft < 0).reverse();

  return (
    <DetailShell backHref="/admin/business/chefs" backLabel="Chefs" title="Documenten te controleren">
      <p className="max-w-3xl text-sm text-ink-700">
        Klik op een chef om het document te openen en goed of af te keuren. Bovenaan staan chefs die binnen {SOON_DAYS}{" "}
        dagen werken, daarna wat het langst wacht. Een cv en een foto hoef je niet te controleren.
      </p>

      <DetailSection title={`Te controleren (${toCheck.length})`}>
        {toCheck.length === 0 ? <Nothing>Er wacht geen document op controle.</Nothing> : null}
        <ul className="divide-y divide-ink-100">
          {toCheck.map((doc) => (
            <Row key={doc.documentId} chefId={doc.chefId} chef={doc.chef} what={DOCUMENT_LABELS[doc.type]}>
              {doc.nextShift ? <strong className="font-medium text-amber-800">Werkt op {day(doc.nextShift)} · </strong> : null}
              {doc.waiting === 0 ? "vandaag binnengekomen" : `wacht ${inDays(doc.waiting)}`}
            </Row>
          ))}
        </ul>
      </DetailSection>

      <DetailSection title={`Verloopt binnen 30 dagen (${soon.length})`}>
        {soon.length === 0 ? <Nothing>Er verloopt binnen 30 dagen niets.</Nothing> : <RunningOut docs={soon} />}
      </DetailSection>

      <DetailSection title={`Verlopen (${over.length})`}>
        {over.length === 0 ? <Nothing>Er is niets verlopen.</Nothing> : <RunningOut docs={over} />}
      </DetailSection>
    </DetailShell>
  );
}

const Nothing = ({ children }: { children: ReactNode }) => <p className="text-sm text-ink-500">{children}</p>;

function RunningOut({ docs }: { docs: DocumentRunningOut[] }) {
  return (
    <ul className="divide-y divide-ink-100">
      {docs.map(({ chefId, chef, type, status, lastDay, daysLeft }, i) => (
        <Row key={i} chefId={chefId} chef={chef} what={DOCUMENT_LABELS[type]}>
          {daysLeft < 0
            ? `verlopen, geldig tot en met ${day(lastDay)}`
            : `geldig tot en met ${day(lastDay)}, ${daysLeft === 0 ? "dat is vandaag" : `nog ${inDays(daysLeft)}`}`}
          {status === null ? " · alleen de datum is ingevuld, er is geen kopie" : null}
        </Row>
      ))}
    </ul>
  );
}

function Row({ chefId, chef, what, children }: { chefId: string; chef: string; what: string; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 text-sm">
      <span className="text-ink-900">
        <Link href={`/admin/business/chefs/${chefId}#documenten`} className="font-medium text-burgundy hover:underline">
          {chef}
        </Link>{" "}
        · {what}
      </span>
      <span className="text-ink-600">{children}</span>
    </li>
  );
}
