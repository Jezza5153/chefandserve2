import type { Shift } from "@/lib/db/schema";
import { contactInWords, contactOnShift, placeOfShift, whyNoAddress, type ClientDefaults } from "@/lib/domain/shift-defaults";
import { eur } from "@/lib/money";

/** What the office agreed about this shift. What is empty on the shift itself comes from the client. */
export function SummaryCard({
  shift,
  confirmedCount,
  usual,
  rateRemark,
}: {
  shift: Shift;
  confirmedCount: number;
  /** Null: the client is gone. */
  usual: ClientDefaults | null;
  /** A rate that is far from the norm of this role, in words. */
  rateRemark?: string | null;
}) {
  const place = usual ? placeOfShift(shift, usual) : shift;
  const noAddress = usual && whyNoAddress(place, usual);
  const contact = usual && contactInWords(contactOnShift(shift, usual.contact));
  return (
    <div className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
      <div className="grid gap-4 md:grid-cols-3">
        <SummaryCell label="Aantal nodig" value={shift.headcount.toString()} />
        <SummaryCell
          label="Bevestigd"
          value={`${confirmedCount} / ${shift.headcount}`}
          highlight={confirmedCount >= shift.headcount}
        />
        <SummaryCell label="Tarief klant" value={shift.clientRateCents ? `${eur(shift.clientRateCents)}/u` : "—"} />
        <SummaryCell label="Tarief chef" value={shift.chefRateCents ? `${eur(shift.chefRateCents)}/u` : "—"} />
        <SummaryCell label="Locatie" value={place.location ?? "—"} />
        <SummaryCell label="Melden bij" value={contact ?? "—"} />
        <SummaryCell label="Kledingeis" value={shift.dressCode?.trim() || usual?.dressCode || "—"} />
        <SummaryCell label="Ordernummer klant" value={shift.clientReference ?? "—"} />
      </div>
      {[noAddress, rateRemark].map((remark) =>
        remark ? (
          <p key={remark} className="mt-4 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-ink-900">
            {remark}
          </p>
        ) : null,
      )}
    </div>
  );
}

function SummaryCell({
  label,
  value,
  highlight,
}: {
  label: string;
  value: string;
  highlight?: boolean;
}) {
  return (
    <div>
      <p className="font-ui text-[10px] uppercase tracking-[0.2em] text-ink-500">
        {label}
      </p>
      <p
        className={`mt-1 whitespace-pre-line font-serif text-base ${
          highlight ? "text-emerald-700" : "text-ink-900"
        }`}
      >
        {value}
      </p>
    </div>
  );
}
