/**
 * RequestStatusBadge — human status pill for a klant portal submission
 * (PR-KLANT-2). No raw backend statuses: every value maps to plain Dutch.
 *
 * Server component (presentational only).
 */

import { CallOffice } from "@/components/CallOffice";
import { StatusBadge, type StatusTone } from "@/components/ui/StatusBadge";
import { requestRoleLabel } from "@/lib/domain/request-role";
import { formatDutchDay } from "@/lib/dutch-time";

type SubmissionStatus =
  | "new"
  | "triaged"
  | "converted"
  | "rejected"
  | "duplicate"
  | "cancelled_by_client";

const LABEL: Record<SubmissionStatus, string> = {
  new: "Nieuw aangevraagd",
  triaged: "In behandeling",
  converted: "Ingepland",
  rejected: "Afgewezen",
  duplicate: "In behandeling",
  cancelled_by_client: "Geannuleerd door jou",
};

const NEXT_STEP: Record<SubmissionStatus, string> = {
  new: "Chef & Serve bekijkt je aanvraag.",
  triaged: "Maarten of Gina zoekt een passende chef.",
  converted: "Je shift staat klaar — bekijk de status onder Mijn shifts.",
  rejected: "Deze aanvraag is niet doorgegaan.",
  duplicate: "We hebben deze aanvraag samengevoegd met een bestaande.",
  cancelled_by_client: "Je hebt deze aanvraag ingetrokken.",
};

const TONE: Record<SubmissionStatus, StatusTone> = {
  new: "amber",
  triaged: "amber",
  converted: "green",
  rejected: "gray",
  duplicate: "gray",
  cancelled_by_client: "gray",
};

export function requestStatusNextStep(status: string): string {
  return NEXT_STEP[(status as SubmissionStatus)] ?? "";
}

/** The next step as a line on the page, with the way to a person when a request is not going ahead. */
export function RequestNextStep({ status }: { status: string }) {
  return (
    <>
      {requestStatusNextStep(status)}
      {status === "rejected" ? (
        <>
          {" "}
          Wil je weten waarom? <CallOffice />
        </>
      ) : null}
    </>
  );
}

/** What was asked for, in words: a request holds the word of the form. */
export function requestRoleWords(role: string | null): string {
  return role?.trim() ? requestRoleLabel(role) : "Personeelsaanvraag";
}

/** "1 maart 2027 t/m 4 maart 2027". A request holds one or two days as "2027-03-01". */
export function requestDayWords(dateNeeded: string | null): string {
  return (dateNeeded ?? "").replace(/\d{4}-\d{2}-\d{2}/g, (day) =>
    formatDutchDay(day, { day: "numeric", month: "long", year: "numeric" }),
  );
}

export function requestStatusLabel(status: string): string {
  return LABEL[(status as SubmissionStatus)] ?? status;
}

export function RequestStatusBadge({ status }: { status: string }) {
  const s = status as SubmissionStatus;
  return (
    <StatusBadge
      tone={TONE[s] ?? "gray"}
      label={LABEL[s] ?? status}
      className="shrink-0"
    />
  );
}
