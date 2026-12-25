import { sourceText } from "@/lib/domain/origin-label";

/** Where a stored delivery came from. */
export const sourceLabel = (source: string): string =>
  source === "resend_inbound" ? "binnenkomende mail" : sourceText(source);
