"use client";

import { useState } from "react";

import { MoneyInput } from "@/components/forms/Fields";
import { euroInputValue, parseEuroCents } from "@/lib/euro";
import { formatEuro } from "@/lib/hours-labels";

/** The field with what the client pays for a cost. Says it at once when that is more than the cost itself. */
export function PassOnAmount({ costCents, cents }: { costCents: number; cents: number | null }) {
  const [typed, setTyped] = useState(euroInputValue(cents));
  const aboveCents = (parseEuroCents(typed).cents ?? 0) - costCents;
  return (
    <>
      <MoneyInput name="sellAmountEur" value={typed} onChange={(e) => setTyped(e.target.value)} />
      {aboveCents > 0 ? (
        <span role="status" className="mt-1 block text-xs text-burgundy">
          Let op: dat is {formatEuro(aboveCents)} meer dan de {formatEuro(costCents)} die de chef declareert.
        </span>
      ) : null}
    </>
  );
}
