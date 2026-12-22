import type { ActionView } from "@/lib/ai/waiting-actions";

/** One action that waits for a yes: what happens, to whom, and the whole text that goes out. */
export function ActionCardView({
  action: { card, status, outcome },
  busy,
  onDecide,
}: {
  action: ActionView;
  busy: boolean;
  onDecide: (decision: "approve" | "cancel") => void;
}) {
  const financial = card.risk === "financial";
  return (
    <section
      aria-label={card.title}
      className={`rounded-lg border p-3 text-left text-sm text-ink-900 ${
        financial ? "border-red-300 bg-red-50" : "border-amber-300 bg-amber-50"
      }`}
    >
      {financial ? (
        <span className="mb-1 inline-block rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-red-800">
          Financieel
        </span>
      ) : null}
      <p className="font-medium">{card.title}</p>
      {card.lines.length > 0 ? (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          {card.lines.map(({ label, value }, i) => (
            <div key={i} className="contents">
              <dt className="text-ink-600">{label}</dt>
              <dd className="min-w-0 whitespace-pre-wrap break-words">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {card.recipients.length > 0 ? (
        <div className="mt-2">
          <p className="text-ink-600">Krijgt bericht</p>
          <ul className="max-h-40 overflow-y-auto">
            {card.recipients.map((recipient) => (
              <li key={recipient} className="break-words">
                {recipient}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {card.text ? (
        <p className="mt-2 whitespace-pre-wrap break-words rounded-md border border-ink-200 bg-white p-2">{card.text}</p>
      ) : null}
      {card.warning ? <p className="mt-2 font-medium">{card.warning}</p> : null}
      {status === "pending" ? (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            onClick={() => onDecide("approve")}
            disabled={busy}
            className="rounded-md bg-ink-900 px-3 py-1.5 text-sm text-white disabled:opacity-50"
          >
            Goedkeuren
          </button>
          <button
            type="button"
            onClick={() => onDecide("cancel")}
            disabled={busy}
            className="rounded-md border border-ink-300 px-3 py-1.5 text-sm text-ink-700 disabled:opacity-50"
          >
            Annuleren
          </button>
        </div>
      ) : (
        <p className="mt-2 text-ink-600">{outcome}</p>
      )}
    </section>
  );
}
