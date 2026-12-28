"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { AssistantChat, askedElsewhere, type AskedElsewhere } from "@/components/ai/AssistantChat";

/** Below this the panel fills the screen. The `sm` of Tailwind. */
const PHONE = "(max-width: 639px)";
const CAN_FOCUS = "a[href], button:not([disabled]), input, textarea, [tabindex='0']";

/**
 * Floating owner-assistant launcher, mounted in the admin shell so the assistant is
 * reachable on every admin page. The layout only mounts it for whoever has the assistant
 * (`assistantReady()`), so here we always render the live chat. On /admin/assistant the
 * page itself has the chat.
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
  /** Once opened the chat stays there, so closing the window does not lose what was typed or is being answered. */
  const [question, setQuestion] = useState<AskedElsewhere | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  /** Where the keyboard goes back to. */
  const opener = useRef<Element | null>(null);
  const pathname = usePathname() ?? "";
  // The onboarding pages have their own bar with buttons at the bottom of the screen.
  const aboveBar = /^\/(chef|client)\/onboarding\b/.test(pathname);
  const onPage = pathname === "/admin/assistant";

  // Page chips and the command bar dispatch `cs-ai:ask`. The question goes along to the chat, also
  // when that is not there yet.
  useEffect(() => {
    if (onPage) return;
    const onAsk = (event: Event) => {
      opener.current = document.activeElement;
      setQuestion(askedElsewhere(event));
      setOpen(true);
      focusChat(panel.current);
    };
    window.addEventListener("cs-ai:ask", onAsk);
    return () => window.removeEventListener("cs-ai:ask", onAsk);
  }, [onPage]);

  useEffect(() => {
    const el = panel.current;
    if (!open || onPage || !el) return;
    focusChat(el);
    el.setAttribute("aria-modal", String(window.matchMedia(PHONE).matches));

    // On a phone the keyboard lies over the page. The panel takes the part that can still be seen.
    const view = window.visualViewport;
    const fit = () => {
      el.style.setProperty("--view-top", `${view!.offsetTop}px`);
      el.style.setProperty("--view-height", `${view!.height}px`);
    };
    if (view) {
      fit();
      view.addEventListener("resize", fit);
      view.addEventListener("scroll", fit);
    }

    // Before anything else hears it: a drawer below it listens to the whole document for the same keys.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "Tab") return;
      // When the button that was used goes away or is switched off, the keyboard is nowhere.
      const active = document.activeElement;
      if (active !== document.body && !el.parentElement!.contains(active)) return;
      event.stopPropagation();
      if (event.key === "Escape") {
        if (!event.isComposing) setOpen(false);
      } else if (window.matchMedia(PHONE).matches) {
        stayInside(el, event);
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      view?.removeEventListener("resize", fit);
      view?.removeEventListener("scroll", fit);
      document.removeEventListener("keydown", onKey, true);
      const back = opener.current;
      if (back instanceof HTMLElement && back.isConnected && back !== document.body) back.focus();
      // The button as it is now, not as it was when the chat opened.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      else launcher.current?.focus();
    };
  }, [open, onPage]);

  if (onPage) return null;
  return (
    <div
      // For DrawerShell: the chat stays within reach while a drawer is open.
      data-beside-dialog
      className={`fixed bottom-[calc(var(--lift)+var(--bottom-nav,env(safe-area-inset-bottom)))] right-5 flex max-h-[calc(100dvh-var(--lift)-var(--bottom-nav,env(safe-area-inset-bottom))-0.75rem)] flex-col items-end gap-3 print:hidden ${layer} ${
        aboveBar ? "[--lift:6rem]" : "[--lift:1.25rem]"
      }`}
    >
      {question !== null && (
        <div
          ref={panel}
          role="dialog"
          aria-label="AI-assistent"
          tabIndex={-1}
          className={`${open ? "flex" : "hidden"} flex-col overflow-hidden bg-bg-gray outline-none max-sm:fixed max-sm:inset-x-0 max-sm:top-[var(--view-top,0px)] max-sm:h-[var(--view-height,100dvh)] sm:h-[520px] sm:max-h-[calc(100vh-7rem)] sm:w-[380px] sm:rounded-xl sm:border sm:border-ink-200 sm:shadow-2xl`}
        >
          <div className="flex items-center justify-between border-b border-ink-200 bg-white py-2 pl-4 pr-2 max-sm:pt-[max(0.5rem,env(safe-area-inset-top))]">
            <div className="flex items-center gap-2">
              <span className="grid h-7 w-7 place-items-center rounded-full bg-burgundy text-white">
                <svg viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4" aria-hidden="true">
                  <path d="M12 2l1.6 4.4L18 8l-4.4 1.6L12 14l-1.6-4.4L6 8l4.4-1.6L12 2Z" />
                </svg>
              </span>
              <div>
                <p className="text-[13px] font-medium leading-tight text-ink-900">AI-assistent</p>
                <p className="font-ui text-[10px] uppercase leading-tight tracking-[0.16em] text-ink-600">
                  {subtitle}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Assistent sluiten"
              className="grid h-11 w-11 place-items-center rounded-md text-ink-600 transition hover:bg-ink-100 hover:text-ink-900"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
          <div className="min-h-0 flex-1 p-3 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <AssistantChat variant="widget" endpoint={endpoint} placeholder={placeholder} question={question} open={open} />
          </div>
        </div>
      )}

      <button
        ref={launcher}
        type="button"
        onClick={() => {
          opener.current = launcher.current;
          setQuestion((q) => q ?? { prompt: "", send: false });
          setOpen((v) => !v);
        }}
        aria-label={open ? "Assistent sluiten" : "Assistent openen"}
        aria-expanded={open}
        className={`${open ? "max-sm:hidden " : ""}flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-burgundy text-white shadow-lg transition hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-burgundy focus-visible:ring-offset-2`}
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

/** To the field, but not on a phone: there it would open the keyboard over half the chat. */
function focusChat(panel: HTMLElement | null): void {
  const typesHere = window.matchMedia("(pointer: fine)").matches;
  const field = typesHere ? panel?.querySelector<HTMLElement>("[data-question]") : null;
  (field ?? panel)?.focus();
}

/** The panel fills a phone, so the keyboard does not go to what lies behind it. */
function stayInside(panel: HTMLElement, event: KeyboardEvent): void {
  const all = [...panel.querySelectorAll<HTMLElement>(CAN_FOCUS)].filter((el) => el.offsetParent !== null);
  const [from, to] = event.shiftKey ? [all[0], all.at(-1)] : [all.at(-1), all[0]];
  const active = document.activeElement;
  if (panel.contains(active) && active !== from && !(event.shiftKey && active === panel)) return;
  event.preventDefault();
  to?.focus();
}
