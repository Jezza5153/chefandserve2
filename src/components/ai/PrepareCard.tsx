"use client";

/** Has the assistant prepare one line of "Klaar voor jou": the chat opens with the card in it. */
export function PrepareCard({ line, label, about, className }: { line: string; label: string; about: string; className: string }) {
  return (
    <button
      type="button"
      aria-label={`${label}: ${about}`}
      onClick={() => window.dispatchEvent(new CustomEvent("cs-ai:ask", { detail: { prepared: line } }))}
      className={className}
    >
      {label}
    </button>
  );
}
