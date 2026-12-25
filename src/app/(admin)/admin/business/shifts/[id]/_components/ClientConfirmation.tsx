import { SubmitButton } from "@/components/forms/SubmitButton";
import type { Placement } from "@/lib/db/schema";
import { formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { formatEuro } from "@/lib/hours-labels";
import { rateText } from "@/lib/terms";

/** What was agreed with the client when this chef was confirmed, and whether the mail about it went out. */
export function ClientConfirmation({
  placement,
  shiftRateCents,
  resend,
}: {
  placement: Placement;
  /** The rate that stands on the shift now. */
  shiftRateCents: number | null;
  /** Left out when there is nothing to send any more: the shift started, or the chef is off it. */
  resend?: (formData: FormData) => Promise<void>;
}) {
  const { agreedClientRateCents: agreed, termsVersion, clientConfirmationSentAt: sentAt } = placement;
  return (
    <div className="mt-3 rounded-lg bg-bg-gray px-3 py-2 text-xs text-ink-700">
      <p>
        Met de klant afgesproken: {agreed ? rateText(agreed) : "geen tarief vastgelegd"},{" "}
        {termsVersion ? `algemene voorwaarden versie ${termsVersion}` : "geen versie van de voorwaarden vastgelegd"}.
      </p>
      {agreed && agreed !== shiftRateCents ? (
        <p className="mt-1 text-amber-800">
          Afgesproken {formatEuro(agreed)}, de dienst{" "}
          {shiftRateCents ? `staat nu op ${formatEuro(shiftRateCents)}` : "heeft nu geen tarief"}. Stem met de klant af
          welk tarief geldt.
        </p>
      ) : null}
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className={sentAt ? undefined : "text-amber-800"}>
          {sentAt
            ? `Bevestiging gemaild op ${formatDutchDay(sentAt, { day: "numeric", month: "long" })} ${formatDutchTime(sentAt)}`
            : "Niet gemaild, voor zover bekend"}
        </p>
        {resend && (
          <form action={resend}>
            <input type="hidden" name="placementId" value={placement.id} />
            <SubmitButton className="rounded-full border border-ink-200 bg-white px-3 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.12em] text-ink-700 hover:border-burgundy hover:text-burgundy">
              Bevestiging opnieuw sturen
            </SubmitButton>
          </form>
        )}
      </div>
    </div>
  );
}
