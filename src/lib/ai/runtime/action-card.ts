/**
 * What somebody sees before approving an action of the assistant.
 *
 * Everything on the card that names a person, a shift, an amount or an address is read from the
 * database with the ids of the action. A name the model filled in is replaced by the real one,
 * also in what is carried out. Nothing found for an id: no card, and the model hears why. Text
 * that will be sent stands on the card in full.
 *
 * The cards themselves are in `cards/`, a file for each area.
 */
import { chefsCards } from "@/lib/ai/runtime/cards/chefs";
import { clientsCards } from "@/lib/ai/runtime/cards/clients";
import { NoCard, type CardList, type Draft } from "@/lib/ai/runtime/cards/find";
import { hoursCards } from "@/lib/ai/runtime/cards/hours";
import { moneyCards } from "@/lib/ai/runtime/cards/money";
import { officeCards } from "@/lib/ai/runtime/cards/office";
import { planningCards } from "@/lib/ai/runtime/cards/planning";
import { shiftCards } from "@/lib/ai/runtime/cards/shifts";
import { hashInput } from "@/lib/ai/runtime/confirm-token";
import { riskOf } from "@/lib/ai/runtime/execute";
import { MAX_LINES } from "@/lib/ai/runtime/lines";
import type { AnyTool } from "@/lib/ai/types";

export type CardItem = {
  label: string;
  /** What this line is worth. The card shows the total of what is still ticked. */
  amountCents?: number;
  /** Who hears something about this line. Also counted under `recipients` of the card. */
  recipients?: string[];
  /** Why this one cannot be done, as in "geen tarief". It stays on the card, and is not carried out. */
  leftOut?: string;
};

export type ActionCard = {
  title: string;
  risk: "outbound" | "financial";
  lines: { label: string; value: string }[];
  /** Several things in one: a line for each, and the person can take some out. */
  items?: CardItem[];
  /** Who gets a message, with the address. */
  recipients: string[];
  /** The whole text somebody else is going to read, or the note that is kept. */
  text?: string;
  warning?: string;
  /** Is there a button that puts it back? If not, `instead` says what to do when it turns out wrong. */
  undo: { can: true } | { can: false; instead?: string };
};

/** One entry per tool that changes something. A tool without an entry cannot be approved. `userId` is who asks. */
export const CARDS = {
  ...planningCards,
  ...shiftCards,
  ...hoursCards,
  ...moneyCards,
  ...chefsCards,
  ...clientsCards,
  ...officeCards,
} as unknown as Record<string, (input: never, userId: string) => Draft | Promise<Draft>>;

export type PreparedAction =
  /** `listIn`: the field of the input that holds what the lines of the card stand for. */
  | { ok: true; tool: string; input: unknown; card: ActionCard; listIn?: string }
  | { ok: false; error: string };

/** The same for two cards that say the same. The order in which the database gave its rows does not count. */
export function fingerprintOf(card: ActionCard): string {
  return hashInput({ ...card, recipients: [...card.recipients].sort(), lines: card.lines.map((l) => `${l.label}: ${l.value}`).sort() });
}

/** What is twice in the list stands on the card once, or it could still happen after somebody took it out. */
function checkedList({ values, items, max = MAX_LINES }: CardList, always: string[]): { values: unknown[]; items: CardItem[] } {
  if (values.length !== items.length) throw new Error(`${values.length} things and ${items.length} lines`);
  const seen = values.map((value) => JSON.stringify(value));
  const first = (_: unknown, i: number) => seen.indexOf(seen[i]!) === i;
  // As they come back from the database, so a line can be compared with the one that was shown.
  const once = { values: values.filter(first), items: JSON.parse(JSON.stringify(items.filter(first))) as CardItem[] };
  // Whoever hears about the card as a whole stays on it, whatever is ticked.
  for (const item of once.items) if (item.recipients) item.recipients = item.recipients.filter((to) => !always.includes(to));
  const most = Math.min(max, MAX_LINES);
  if (once.items.length > most) throw new NoCard(`Op één kaart passen hoogstens ${most} regels, en dit zijn er ${once.items.length}. Doe het in delen.`);
  if (once.items.every((item) => item.leftOut)) {
    const why = once.items.map((item) => `${item.label} (${item.leftOut})`).join("; ");
    throw new NoCard(why ? `Er is niets dat nu kan: ${why}.` : "Er is niets om te doen.");
  }
  return once;
}

/** The card for one action, and the input as it will be carried out after approval. */
export async function prepareAction(tool: AnyTool, rawInput: unknown, userId: string): Promise<PreparedAction> {
  const build = CARDS[tool.name];
  if (!build) return { ok: false, error: `"${tool.title}" kan niet via de assistent. Doe dit zelf op de pagina.` };
  try {
    const input = tool.input.parse(rawInput);
    const { names, list, lines = [], recipients = [], ...card } = await build(input as never, userId);
    const { values, items } = list ? checkedList(list, recipients) : {};
    return {
      ok: true,
      tool: tool.name,
      input: { ...input, ...names, ...(list && { [list.field]: values }) },
      card: {
        title: card.title,
        ...(card.text ? { text: card.text } : {}),
        ...(card.warning ? { warning: card.warning } : {}),
        risk: riskOf(tool, input) === "financial" ? "financial" : "outbound",
        lines: lines.flatMap(([label, value]) => (value ? [{ label, value }] : [])),
        ...(items && { items }),
        recipients: [...new Set([...recipients, ...(items ?? []).flatMap((item) => (item.leftOut ? [] : (item.recipients ?? [])))])],
        undo: card.undo,
      },
      ...(list && { listIn: list.field }),
    };
  } catch (err) {
    if (err instanceof NoCard) return { ok: false, error: err.message };
    console.error(`[ai] no card for ${tool.name}:`, err instanceof Error ? err.message : err);
    return { ok: false, error: `De gegevens voor "${tool.title}" zijn niet gevonden. Zoek ze eerst op.` };
  }
}
