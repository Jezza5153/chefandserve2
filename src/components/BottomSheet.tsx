"use client";

import { useId, type ReactNode, type RefObject } from "react";

/**
 * A panel that comes up from the bottom of the screen. Open it with `ref.current?.showModal()`:
 * the browser then keeps the focus inside, closes it on Escape and gives the focus back to the
 * button. A tap beside it or on a link inside closes it too.
 *
 * Put it outside anything that is hidden on a wide screen. A phone that is turned would hide an
 * open panel, while the page behind it stays blocked.
 */
export function BottomSheet({
  ref,
  title,
  children,
}: {
  ref: RefObject<HTMLDialogElement | null>;
  title: string;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClick={(event) => {
        const target = event.target as Element;
        if (target === event.currentTarget || target.closest("a")) event.currentTarget.close();
      }}
      className="mx-0 mb-0 mt-auto w-full max-w-none rounded-t-2xl bg-white text-ink-900 backdrop:bg-ink-900/40"
    >
      <div className="mx-auto flex h-[85dvh] max-w-3xl flex-col pb-[env(safe-area-inset-bottom)]">
        <div className="flex items-center justify-between border-b border-ink-100 py-1 pl-4 pr-2">
          <h2 id={titleId} className="font-ui text-sm font-medium text-ink-900">
            {title}
          </h2>
          <button
            type="button"
            onClick={(event) => event.currentTarget.closest("dialog")?.close()}
            className="min-h-11 px-3 font-ui text-sm font-medium text-burgundy"
          >
            Sluiten <span aria-hidden="true">✕</span>
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
