import type { ReactNode } from "react";

import type { Answer } from "@/lib/portal-answers";

const LOOK = {
  done: "border-emerald-300 bg-emerald-50 text-emerald-900",
  attention: "border-amber-300 bg-amber-50 text-amber-900",
  refused: "border-burgundy/30 bg-burgundy/5 text-burgundy",
};

/** What the button that was just clicked did, on top of the page. `more` adds what only the page knows. */
export function AnswerNote({ answer, more }: { answer: Answer | null; more?: ReactNode }) {
  if (!answer) return null;
  return (
    <p role={answer.tone === "done" ? "status" : "alert"} className={`my-4 rounded-lg border px-4 py-2.5 text-sm ${LOOK[answer.tone]}`}>
      {answer.text}
      {more ? <> {more}</> : null}
    </p>
  );
}
