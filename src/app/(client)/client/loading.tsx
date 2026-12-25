/** Stands in the client portal, under the menu, until the page is there. */
const PULSE = "animate-pulse rounded bg-ink-100";

export default function ClientLoading() {
  return (
    <div role="status">
      <p className="text-sm text-ink-700">Even geduld, de pagina wordt geladen.</p>
      <div aria-hidden className="mt-6 space-y-4">
        <div className={`${PULSE} h-8 w-56`} />
        {[1, 2, 3].map((i) => (
          <div key={i} className="rounded-lg border border-ink-200 bg-white p-5">
            <div className={`${PULSE} h-4 w-40`} />
            <div className={`${PULSE} mt-3 h-4 w-full`} />
          </div>
        ))}
      </div>
    </div>
  );
}
