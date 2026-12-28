/**
 * HumanStatusBadge — PR-CHEF-1.
 *
 * Small pill rendering the Dutch label for a shift_hours status. Use this
 * everywhere a status is shown inline (queue rows, list items, chef
 * dashboard cards).
 *
 * NEVER stringify a raw status in JSX — always go through this component
 * or humanStatus() from hours-labels.ts.
 */

import { humanStatus, statusTone, type HoursStatus, type Viewer } from "@/lib/hours-labels";
import { StatusBadge } from "@/components/ui/StatusBadge";

/**
 * Maps a shift_hours status to a tone and a label, for whoever reads it. Without a viewer it says
 * what the office reads. The chef portal passes `label`: the same words, in the chef's language.
 */
export function HumanStatusBadge({
  status,
  viewer,
  label = humanStatus(status, viewer),
}: {
  status: HoursStatus;
  viewer?: Viewer;
  label?: string;
}) {
  return <StatusBadge tone={statusTone(status)} label={label} />;
}
