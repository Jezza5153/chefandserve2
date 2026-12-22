"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { AssistantChat } from "@/components/ai/AssistantChat";

/**
 * Floating owner-assistant launcher, mounted in the admin shell so the assistant is
 * reachable on every admin page — not just /admin/assistant. Same brain + tools + confirm
 * gate; this is purely a second UI surface. The layout only mounts it for whoever has the
 * assistant (`assistantReady()`), so here we always render the live chat.
 */
export function AssistantWidget({
  endpoint = "/api/ai/chat",
  subtitle = "Je rechterhand",
  placeholder = "Stel een vraag, bijvoorbeeld: “wie heeft z’n uren nog niet goedgekeurd?”",
  layer = "z-50",
}: {
  endpoint?: string;
  subtitle?: string;
  placeholder?: string;
  /** The office opens it from a drawer (z-50); a portal keeps it below the consent window (z-45). */
  layer?: string;
} = {}) {
  const [open, setOpen] = useState(false);
  /** Once opened the chat stays there, so closing the window does not lose what was typed. */
  const [question, setQuestion] = useState<string | null>(null);
  // The onboarding pages have their own bar with buttons at the bottom of the screen.
  const aboveBar = /^\/(chef|client)\/onboarding\b/.test(usePathname() ?? "");

  // Quick-ask (wave W2): page chips dispatch `cs-ai:ask` — open the widget with the question
  // typed in. A chat that is already there listens for the same event.
  useEffect(() => {
    const onAsk = (e: Event) => {
      setQuestion((q) => q ?? (e as CustomEvent<{ prompt?: string }>).detail?.prompt ?? "");
      setOpen(true);
    };
    window.addEventListener("cs-ai:ask", onAsk);
    return () => window.removeEventListener("cs-ai:ask", onAsk);
  }, []);

  return (
    <div
      className={`fixed bottom-[calc(var(--lift)+var(--bottom-nav,env(safe-area-inset-bottom)))] right-5 flex max-h-[calc(100dvh-var(--lift)-var(--bottom-nav,env(safe-area-inset-bottom))-0.75rem)] flex-col items-end gap-3 print:hidden ${layer} ${
        aboveBar ? "[--lift:6rem]" : "[--lift:1.25rem]"
      }`}
    >
      {question !== null && (
        <div className={`${open ? "flex" : "hidden"} h-[70vh] max-h-[520px] w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-xl border border-ink-200 bg-bg-gray shadow-2xl sm:h-[520px] sm:max-h-[calc(100vh-7rem)] sm:w-[380px]`}>
          <div className="flex items-center justify-between border-b border-ink-200 bg-white px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="grid h-7 w-7 place-items-center rounded-full bg-burgundy text-white">
                <svg viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4" aria-hidden="true">
                  <path d="M12 2l1.6 4.4L18 8l-4.4 1.6L12 14l-1.6-4.4L6 8l4.4-1.6L12 2Z" />
                </svg>
              </span>
              <div>
                <p className="text-[13px] font-medium leading-tight text-ink-900">Assistent</p>
                <p className="font-ui text-[10px] uppercase leading-tight tracking-[0.16em] text-ink-500">
                  {subtitle}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Assistent sluiten"
              className="rounded-md p-1 text-ink-500 transition hover:bg-ink-100 hover:text-ink-900"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
          <div className="flex-1 overflow-hidden p-3">
            <AssistantChat variant="widget" endpoint={endpoint} placeholder={placeholder} question={question} />
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => {
          setQuestion((q) => q ?? "");
          setOpen((v) => !v);
        }}
        aria-label={open ? "Assistent sluiten" : "Assistent openen"}
        className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-burgundy text-white shadow-lg transition hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-burgundy focus-visible:ring-offset-2"
      >
        {open ? (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-6 w-6" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6L6 18" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-6 w-6" aria-hidden="true">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M7.5 9h9M7.5 12.5h6M21 12a8.5 8.5 0 0 1-12.4 7.55L3 21l1.45-5.6A8.5 8.5 0 1 1 21 12Z"
            />
          </svg>
        )}
      </button>
    </div>
  );
}
