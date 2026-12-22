"use client";

import Link from "next/link";
import { useRef, useState } from "react";

import { withoutSlash } from "@/lib/seo";
import { navigation, site } from "@/lib/site";

/**
 * The menu below 1280 px, where the header has no room for the links on one line.
 *
 * A native modal <dialog>: the browser keeps focus inside, closes it with Escape and gives
 * focus back to the button. Only the click outside is ours: the dialog has no padding, so a
 * click that lands on the element itself was on the backdrop.
 */
export function MobileMenu() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  const close = () => dialog.current?.close();

  return (
    <>
      <button
        type="button"
        aria-label="Menu openen"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="mobiel-menu"
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
        className="inline-flex h-11 w-11 items-center justify-center rounded-full text-ink-900 transition-colors hover:text-burgundy xl:hidden"
      >
        <Lines d="M4 7h16M4 12h16M4 17h16" />
      </button>

      <dialog
        ref={dialog}
        id="mobiel-menu"
        aria-label="Menu"
        onClose={() => setOpen(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
        className="m-0 ml-auto h-dvh max-h-none w-80 max-w-[85vw] overscroll-contain bg-white text-ink-900 backdrop:bg-black/60"
      >
        <div className="flex min-h-full flex-col px-6 pb-8 pt-5">
          <button
            type="button"
            aria-label="Menu sluiten"
            onClick={close}
            className="-mr-2 inline-flex h-11 w-11 items-center justify-center self-end rounded-full transition-colors hover:text-burgundy"
          >
            <Lines d="M6 6l12 12M18 6L6 18" />
          </button>

          <nav aria-label="Menu" className="mt-2">
            <ul className="divide-y divide-ink-200">
              {[...navigation.main, { label: "Inloggen", href: "/login" }].map((item) => (
                <li key={item.href}>
                  <Link
                    href={withoutSlash(item.href)}
                    onClick={close}
                    className="block py-4 font-serif text-lg transition-colors hover:text-burgundy"
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          <div className="mt-8 space-y-3 text-center font-ui text-sm font-medium">
            <Link
              href={site.intake.client}
              onClick={close}
              className="block rounded-full bg-burgundy px-6 py-3.5 text-white transition-colors hover:bg-burgundy-900"
            >
              Personeel aanvragen
            </Link>
            <Link
              href={site.intake.chef}
              onClick={close}
              className="block rounded-full border border-ink-900 px-6 py-3.5 transition-colors hover:border-burgundy hover:text-burgundy"
            >
              Aanmelden als chef
            </Link>
            <a
              href={`tel:${site.phone}`}
              className="block py-3 text-burgundy underline-offset-4 hover:underline"
            >
              Bel {site.phoneDisplay}
            </a>
          </div>
        </div>
      </dialog>
    </>
  );
}

function Lines({ d }: { d: string }) {
  return (
    <svg
      aria-hidden="true"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <path d={d} />
    </svg>
  );
}
