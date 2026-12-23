"use server";

import { revalidatePath } from "next/cache";

import { field, readFirst, WHAT_I_KNOW, whoPresses } from "@/components/dashboard/fact-words";
import { decideFact, previewFact, RULE_TEXT, type FactEffect } from "@/lib/domain/facts";

/** "Ja, onthoud" and "Nee" at a proposal of the person who presses. */
export async function answerProposal(previous: string | null, data: FormData): Promise<string | null> {
  const { by, refused } = await whoPresses("mine");
  if (refused) return refused;
  const id = field(data, "proposal");

  if (field(data, "answer") !== "yes") {
    const res = await decideFact({ id, answer: "no" }, by);
    revalidatePath(WHAT_I_KNOW);
    return res.ok ? null : res.error;
  }

  const effect = field(data, "effect");
  const change = {
    text: field(data, "text"),
    chefId: field(data, "chefId") || null,
    clientId: field(data, "clientId") || null,
    effect: Object.hasOwn(RULE_TEXT, effect) ? (effect as FactEffect) : null,
  };
  // What is wrong with it is said by `decideFact`, which knows the proposal as well.
  const preview = await previewFact(change, by);
  const first = preview.ok ? readFirst(preview, "Ja, onthoud") : null;
  if (first && previous !== first) return first;

  const res = await decideFact({ id, answer: "yes", change }, by);
  if (!res.ok) return res.error;
  revalidatePath(WHAT_I_KNOW);
  return null;
}
