/**
 * An e-mail address that another chef (or client) already has. That can be right, two branches with
 * one inbox, and it can be a typing mistake that sends somebody's mail to a stranger. So the form
 * asks once, and saves after a tick.
 */
import { findSame, type PersonKind } from "@/lib/domain/new-people";

/** The end of the refusal. With this sentence on the screen the form shows the tick. */
export const SHARED_EMAIL_ASK = "Is dat zo bedoeld? Zet dan het vinkje bij 'Toch met dit e-mailadres' en sla nog een keer op.";
/** The tick. Its value is the address it was set for, so it says nothing about another one. */
export const SHARED_EMAIL_FIELD = "sharedEmail";

/** Why the new address of this chef or client is not saved yet, or null. */
export async function sharedEmailProblem(
  kind: PersonKind,
  own: { id: string; email: string | null },
  form: FormData,
  email: string | null,
): Promise<string | null> {
  const plain = (typed: unknown) => String(typed ?? "").trim().toLowerCase();
  if (!email || plain(own.email) === email || plain(form.get(SHARED_EMAIL_FIELD)) === email) return null;
  // Who may change this page may open the page of every other one, so the name is no secret here.
  const same = await findSame(kind, { email }, new Set([`${kind}s.read`]));
  const others = same.filter((match) => match.record && match.id !== own.id);
  if (others.length === 0) return null;
  const names = others.map((match) => match.name).join(" en ");
  return `Er is niets opgeslagen: ${email} staat ook bij ${names}. ${SHARED_EMAIL_ASK}`;
}
