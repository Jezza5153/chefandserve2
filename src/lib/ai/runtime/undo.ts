/**
 * Puts back what the assistant did, when the person who let it do that clicks "Ongedaan maken". No model
 * comes near this, and none hears more than that it happened.
 *
 * Only what is still exactly as the assistant left it goes back, once, through the function that the
 * screens use, and only for somebody who still has the right to do it. Something that was changed since
 * then stays, and the answer says so.
 */
import { resolveAiActor } from "@/lib/ai/runtime/actor";
import { idsIn } from "@/lib/ai/runtime/execute";
import { finishUndo, releaseUndo, takeUndo, type Owner, type Undone } from "@/lib/ai/runtime/store";
import { chefsUndo } from "@/lib/ai/runtime/undo/chefs";
import { clientsUndo } from "@/lib/ai/runtime/undo/clients";
import { hoursUndo } from "@/lib/ai/runtime/undo/hours";
import type { AnyUndoKind } from "@/lib/ai/runtime/undo/kind";
import { moneyUndo } from "@/lib/ai/runtime/undo/money";
import { officeUndo } from "@/lib/ai/runtime/undo/office";
import { planningUndo } from "@/lib/ai/runtime/undo/planning";
import { recordAuditCore } from "@/lib/audit";
import type { UndoStep } from "@/lib/db/schema";

/** Every kind of step that a tool can give in `undo`. */
export const UNDO_KINDS: Record<string, AnyUndoKind> = {
  ...planningUndo,
  ...hoursUndo,
  ...moneyUndo,
  ...chefsUndo,
  ...clientsUndo,
  ...officeUndo,
};

export type UndoAnswer =
  | { known: false }
  | { known: true; refused: { status: 403 | 409 | 500; error: string } }
  /** What came of it, also when it was undone before. */
  | { known: true; refused?: undefined; outcome: string };

const LATE = "Dit kan niet (meer) ongedaan worden gemaakt.";
const NO_RIGHT = "Je hebt geen toestemming (meer) om dit te wijzigen. Er is niets teruggezet.";
const BUSY = "Dit wordt al ongedaan gemaakt. Kijk zo opnieuw.";

export async function undoAction(who: Owner, id: string): Promise<UndoAnswer> {
  const { taken, state, view } = await takeUndo(who, id);
  if (!taken) {
    if (state === "gone") return { known: false };
    if (state === "done" && view?.said) return { known: true, outcome: view.said };
    return { known: true, refused: { status: 409, error: state === null ? LATE : BUSY } };
  }

  let undone: Undone = { back: [], kept: [] };
  let unsure = false;
  let count = 0;
  try {
    if (!(await mayUndo(who.userId, taken.steps))) {
      await releaseUndo(id);
      return { known: true, refused: { status: 403, error: NO_RIGHT } };
    }
    ({ unsure, count, ...undone } = await putBack(who.userId, taken.steps));
  } catch (err) {
    console.error("[ai] undo failed:", err instanceof Error ? err.message : err);
    undone.kept.push("Er ging iets mis. Kijk na hoe het nu staat.");
  }
  if (undone.back.length > 0 || unsure) await writeDown(who.userId, id, taken, { back: count, kept: taken.steps.length - count });
  if (undone.back.length === 0) {
    await releaseUndo(id);
    return { known: true, refused: { status: 409, error: [...(unsure ? [] : ["Er is niets teruggezet."]), ...undone.kept].join(" ") } };
  }

  await finishUndo(id, undone);
  return { known: true, outcome: [`Ongedaan gemaakt: ${undone.back.join("; ")}.`, ...undone.kept].join(" ") };
}

/** Of this moment, not of when it was done. */
async function mayUndo(userId: string, steps: UndoStep[]): Promise<boolean> {
  const { effectivePerms } = await resolveAiActor(userId);
  return steps.every(({ kind }) => {
    const right = UNDO_KINDS[kind]?.right;
    return right === undefined ? false : right === null || effectivePerms.has(`${right.resource}.${right.action}`);
  });
}

/** The last thing that was done goes back first. One that fails does not stop the others, and leaves it `unsure`. */
async function putBack(userId: string, steps: UndoStep[]): Promise<Undone & { unsure: boolean; count: number }> {
  const back: UndoStep[] = [];
  const changed: string[] = [];
  const unsure: string[] = [];
  for (const step of steps.toReversed()) {
    const { kind, data, label } = step;
    const way = UNDO_KINDS[kind]!;
    try {
      if ((await way.still(data, userId)) && (await way.back(data, userId))) back.push(step);
      else changed.push(label);
    } catch (err) {
      console.error(`[ai] undo of ${kind} failed:`, err instanceof Error ? err.message : err);
      unsure.push(`Niet zeker: bij ${label} ging iets mis. Kijk na hoe het nu staat.`);
    }
  }
  const kept =
    changed.length > MANY
      ? [`Niet teruggezet, want daarna veranderd: ${changed.join("; ")}.`]
      : changed.map((label) => `Niet teruggezet: ${label} is daarna veranderd.`);
  return { back: named(back), kept: [...kept, ...unsure], unsure: unsure.length > 0, count: back.length };
}

const MANY = 3;
/** Each by its name, or many of one kind as a number. */
function named(steps: UndoStep[]): string[] {
  const kinds = [...new Set(steps.map(({ kind }) => kind))];
  return kinds.flatMap((kind) => {
    const labels = steps.filter((step) => step.kind === kind).map(({ label }) => label);
    const { together } = UNDO_KINDS[kind]!;
    return together && labels.length > MANY ? [together(labels.length)] : labels;
  });
}

/** What was put back stays put back, also when writing it down fails. */
async function writeDown(userId: string, id: string, { tool, steps }: { tool: string; steps: UndoStep[] }, { back, kept }: { back: number; kept: number }): Promise<void> {
  const ids = [...new Set(steps.flatMap(({ data }) => idsIn(data)))];
  await recordAuditCore({
    userId,
    action: "ai.tool_undone",
    resource: "ai_tool",
    resourceId: id,
    after: { tool, action: id, ids, back, kept, _ai: { requestedBy: userId } },
  }).catch((err: unknown) => console.error("[ai] audit of an undo failed:", err instanceof Error ? err.message : err));
}
