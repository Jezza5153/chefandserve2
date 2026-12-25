import { useId } from "react";

import type { FAQ } from "@/lib/faqs";

/**
 * FAQ list. Each item is a real <details>: the answer is in the page when it is closed too,
 * so a search engine, find-in-page and a browser without JavaScript all see it.
 * Schema is emitted separately via FAQPage JSON-LD.
 */
export function FAQAccordion({
  faqs,
  heading = "Veelgestelde vragen",
}: {
  faqs: FAQ[];
  heading?: string;
}) {
  const headingId = useId();

  return (
    <section className="my-12" aria-labelledby={heading ? headingId : undefined}>
      {heading && (
        <h2
          id={headingId}
          className="mb-6 font-serif text-section-mobile md:text-section-tablet lg:text-section-desktop"
        >
          {heading}
        </h2>
      )}
      <div className="space-y-3">
        {faqs.map((faq, i) => (
          <details
            key={i}
            open={i === 0}
            className="group overflow-hidden rounded border border-gray-200 bg-white"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 transition-colors hover:bg-bg-gray focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-burgundy [&::-webkit-details-marker]:hidden">
              <span className="font-medium text-ink-900">{faq.q}</span>
              <span
                className="shrink-0 text-burgundy transition-transform group-open:rotate-180"
                aria-hidden
              >
                ▾
              </span>
            </summary>
            <div className="border-t border-gray-100 px-5 py-4 leading-relaxed text-ink-700">
              {faq.a}
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}
