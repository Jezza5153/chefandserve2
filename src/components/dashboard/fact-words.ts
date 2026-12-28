/** Shared by the buttons that write about people: who presses, and what somebody has to know first. */
import { formatDutchDay } from "@/lib/dutch-time";
import type { By, FactPreview } from "@/lib/domain/facts";
import { isImpersonating } from "@/lib/domain/impersonation";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";
import { PORTAL_ANSWERS } from "@/lib/portal-answers";

export const WHAT_I_KNOW = "/admin/assistant/geheugen";

/** The pages with these buttons. The right is that of the page; what is written asks its own. */
export type FactPage = "chef" | "client" | "mine";
export const FACT_PAGES: Record<FactPage, { resource: string; action: string; path: (id: string) => string }> = {
  chef: { resource: "chefs", action: "write", path: (id: string) => `/admin/business/chefs/${encodeURIComponent(id)}` },
  client: { resource: "clients", action: "write", path: (id: string) => `/admin/business/clients/${encodeURIComponent(id)}` },
  mine: { resource: "assistant", action: "use", path: () => WHAT_I_KNOW },
};

export const field = (data: FormData, name: string) => String(data.get(name) ?? "").trim();

/** `refused`: nothing is written while somebody looks along. */
export async function whoPresses(page: FactPage): Promise<{ by: By; refused: string | null }> {
  const { resource, action } = FACT_PAGES[page];
  const session = await requirePermission(resource, action);
  return {
    by: { userId: session.user.id, rights: await effectivePermissionKeys(session) },
    refused: (await isImpersonating()) ? PORTAL_ANSWERS.viewing_as.text : null,
  };
}

export const factDay = (day: Date | string) => formatDutchDay(day, { day: "numeric", month: "long", year: "numeric" });

/**
 * What changes besides the new line itself: the rule it takes the place of, and the shifts that already
 * stand. Null when there is nothing to tell. `old` is the line somebody is changing.
 *
 * The form shows it as its answer. The same answer coming back with the next press means that this
 * person read it; when something changed in the meantime there is another sentence to read first.
 */
export function readFirst(preview: FactPreview, button: string, old?: { id: string; effect: string | null }): string | null {
  const { replaces, planned, effect } = preview;
  const said: string[] = [];
  if (replaces && replaces.id !== old?.id) {
    const from = [replaces.saidBy, replaces.decidedAt && factDay(replaces.decidedAt)].filter(Boolean).join(", ");
    said.push(`Dit komt in de plaats van "${replaces.statement}"${from ? ` (${from})` : ""}.`);
  }
  if (planned.length > 0 && !preview.known && old?.effect !== effect) {
    said.push(`Staat nu nog gepland: ${planned.map((p) => p.line).join("; ")}. Dat blijft staan, en niemand krijgt hiervan bericht.`);
  }
  return said.length > 0 ? `${said.join(" ")} Klopt dat? Druk dan nog een keer op "${button}".` : null;
}
