/** Between the forms that add a chef or client and `lib/domain/new-people`. */
import { canJudge, type Added } from "@/lib/domain/new-people";

import type { AddAnswer } from "./AddPersonForm";

/** Which matches a person looked at and found to be somebody else. Without the tick: none. */
export const seenIn = (form: FormData): string[] => (form.get("again") === "on" ? form.getAll("seen").map(String) : []);

/** What the form shows when nobody was added. */
export const whyNot = ({ error, same }: Extract<Added, { ok: false }>): AddAnswer => ({
  error,
  same,
  mayDecide: same !== undefined && canJudge(same),
});
