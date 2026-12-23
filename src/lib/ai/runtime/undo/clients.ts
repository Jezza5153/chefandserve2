/** Putting back what the assistant did on a client. */
import type { AnyUndoKind } from "@/lib/ai/runtime/undo/kind";

export const clientsUndo: Record<string, AnyUndoKind> = {};
