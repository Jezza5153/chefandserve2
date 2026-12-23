/** One way to put something back. Every area has its own in a file here; `runtime/undo.ts` runs them. */
import type { ToolPermission } from "@/lib/ai/types";

export type UndoKind<T> = {
  /** The right of the tool that did it, asked again now. Null: it is about something of this person only. */
  right: ToolPermission | null;
  /** Is it still exactly as the assistant left it? */
  still: (data: T, userId: string) => Promise<boolean>;
  /**
   * Puts it back with the function that the screens use, and only when nobody changed it since `still`
   * looked. False: it was not put back.
   */
  back: (data: T, userId: string) => Promise<boolean>;
  /** One name for many of them, as in "14 concepten": nobody reads fourteen names. */
  together?: (n: number) => string;
};
export type AnyUndoKind = UndoKind<unknown>;

/** Keeps the type of `data`, which comes out of the database as it went in. */
export const undoKind = <T>(kind: UndoKind<T>): AnyUndoKind => kind as unknown as AnyUndoKind;
