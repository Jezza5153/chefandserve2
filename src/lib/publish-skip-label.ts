import type { PublishSkip } from "@/lib/domain/roster-publish";

/** Why a draft was not published, in words for the office. */
export const PUBLISH_SKIP_LABEL: Record<PublishSkip["reason"], string> = {
  blocked: "geblokkeerd op die dag",
  klant_blocked: "op de blokkeerlijst van deze klant",
  conflict: "heeft al een andere dienst",
  full: "dienst is al vol",
  shift_cancelled: "dienst is geannuleerd",
};
