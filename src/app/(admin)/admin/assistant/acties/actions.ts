"use server";

import { revalidatePath } from "next/cache";

import { field } from "@/components/dashboard/fact-words";
import { audienceOf } from "@/lib/ai/config";
import { undoAction } from "@/lib/ai/runtime/undo";
import { isImpersonating } from "@/lib/domain/impersonation";
import { requirePermission } from "@/lib/permissions";
import { PORTAL_ANSWERS } from "@/lib/portal-answers";

/** "Ongedaan maken", the same as in the chat. An action of somebody else does not exist here. */
export async function putBack(_previous: string | null, data: FormData): Promise<string | null> {
  const { user } = await requirePermission("assistant", "use");
  if (await isImpersonating()) return PORTAL_ANSWERS.viewing_as.text;
  const surface = audienceOf(user);
  const undone = surface ? await undoAction({ userId: user.id, surface }, field(data, "action")).catch(() => null) : null;
  revalidatePath("/admin/assistant/acties");
  if (!undone) return "Het is niet gelukt. Kijk na hoe het nu staat.";
  if (!undone.known) return "Deze actie bestaat niet meer.";
  return undone.refused?.error ?? null;
}
