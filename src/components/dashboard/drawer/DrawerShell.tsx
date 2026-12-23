"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/** The chat (AssistantWidget). It can be opened from a drawer, so it stays within reach. */
const BESIDE = "[data-beside-dialog]";

/**
 * Nothing on the page can be reached any more by mouse, keyboard or screen reader, except the dialog
 * and what is marked to stay beside it. Gives back how to open it up again, just as it was.
 */
export function closeOff(dialog: Element): () => void {
  const closed: Element[] = [];
  const close = (el: Element) => {
    // Next.js says there which page opened.
    if (el.matches(`${BESIDE}, next-route-announcer`) || el.hasAttribute("inert")) return;
    if (el.querySelector(BESIDE)) return [...el.children].forEach(close);
    el.setAttribute("inert", "");
    closed.push(el);
  };
  for (let el = dialog; el.parentElement && el.tagName !== "BODY"; el = el.parentElement) {
    for (const other of el.parentElement.children) if (other !== el) close(other);
  }
  return () => closed.forEach((el) => el.removeAttribute("inert"));
}

/**
 * The dashboard drawer overlay — a mini-workbench, not a detail page. Right-side
 * panel on desktop (~480px), full-screen bottom-sheet on mobile with a sticky
 * header. Backdrop click + Escape close it by navigating back to `closeHref`
 * (which clears the ?drawer= param, so the server-rendered drawer unmounts and
 * the dashboard behind it is shown again). Body scroll is locked while open.
 *
 * a11y (QA-harden): a dialog — focus moves into the panel on open, the page behind it is closed
 * off (`closeOff`), and focus is restored to the trigger on close. Not `aria-modal`: that would
 * also hide the chat from a screen reader, and the chat can be opened from here. Without the chat
 * Tab stays in the panel; with it Tab goes on to the chat.
 *
 * Content is server-rendered and passed as children — this shell is pure chrome.
 */
export function DrawerShell({
  title,
  closeHref,
  children,
}: {
  title: string;
  closeHref: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = () => router.push(closeHref, { scroll: false });
    const trigger = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    panel?.focus();
    const openUp = closeOff(dialogRef.current!);

    const focusablesIn = (el: HTMLElement) =>
      Array.from(
        el.querySelectorAll<HTMLElement>(
          'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
        ),
      ).filter((n) => n.offsetParent !== null);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        return;
      }
      if (e.key === "Tab" && panel && !document.querySelector(BESIDE)) {
        const f = focusablesIn(panel);
        if (f.length === 0) {
          e.preventDefault();
          panel.focus();
          return;
        }
        const first = f[0];
        const last = f[f.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && (active === first || active === panel)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
      openUp(); // first: what is closed off cannot get the focus
      // Restore focus to whatever opened the drawer (best-effort across the re-render).
      trigger?.focus?.();
    };
  }, [closeHref, router]);

  const close = () => router.push(closeHref, { scroll: false });

  return (
    <div ref={dialogRef} className="fixed inset-0 z-50 print:hidden" role="dialog" aria-label={title}>
      <button aria-label="Sluiten" onClick={close} className="absolute inset-0 cursor-pointer bg-ink-900/30 backdrop-blur-[1px]" />
      <div
        ref={panelRef}
        tabIndex={-1}
        className="absolute inset-x-0 bottom-0 flex max-h-[90vh] flex-col rounded-t-2xl border-t border-ink-200 bg-bg-gray shadow-2xl outline-none md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:w-[480px] md:rounded-none md:border-l md:border-t-0"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-ink-200 bg-white px-5 py-4">
          <p className="min-w-0 flex-1 truncate font-serif text-lg text-ink-900">{title}</p>
          <button
            type="button"
            onClick={close}
            aria-label="Sluiten"
            className="ml-3 shrink-0 rounded-md p-1.5 text-ink-500 transition hover:bg-ink-100 hover:text-ink-900"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}
