"use client";

/**
 * ConsentGate — plain-Dutch window shown when the user hasn't yet
 * consented to the current version of the data-usage agreement.
 *
 * "AVG consent" NEVER appears in the user-facing copy — we say
 * "Gegevensgebruik akkoord" (per the plan's UX rule #10).
 *
 * Two buttons: Akkoord (writes consent_log row via server action) /
 * Lees privacyverklaring (link to /privacy-chef or /privacy-klant).
 *
 * When AVG_CONSENT_ENFORCED is false (V1 default) it is a modal with a small
 * dismiss link. When true (`enforce={true}`) the server only opens the privacy page
 * of the portal, see `requireAuth`. There it is a card below the page that cannot be
 * dismissed, so a privacy request and logging out stay within reach.
 *
 * Somebody who just took the agreement back reads that on the privacy page, and is not asked again on
 * top of it: the modal waits for another page, the card becomes one line with a button.
 *
 * Under "Bekijk als" nobody can agree, so it only explains that. It stays below the
 * banner (z-50) and the "Stop" button there is part of the Tab order.
 */

import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { SubmitButton } from "@/components/forms/SubmitButton";
import { safeNextPath } from "@/lib/safe-next";

type Props = {
  enforce: boolean;
  privacyHref: string;
  acceptAction: () => Promise<void>;
};

/** The "Stop" button of `ImpersonationBanner`: there only while viewing as somebody else. */
const stopButton = () =>
  document.querySelector<HTMLElement>('form[action="/api/impersonate/stop"] button');
const never = () => () => {};

export function ConsentGate(props: Props) {
  const viewingAs = useSyncExternalStore(never, () => Boolean(stopButton()), () => false);
  const onPrivacyPage = /^\/(chef|client)\/privacy$/.test(usePathname() ?? "");
  const [takenBack, setTakenBack] = useState(false);
  useLayoutEffect(() => {
    // The line of `ConsentWithdrawal`.
    setTakenBack(onPrivacyPage && document.getElementById("agreement-taken-back") !== null);
  }, [onPrivacyPage]);

  if (onPrivacyPage && !props.enforce) return null;
  if (takenBack && !viewingAs) return <AgreeAgain open={() => setTakenBack(false)} />;
  return <ConsentWindow {...props} viewingAs={viewingAs} />;
}

function AgreeAgain({ open }: { open: () => void }) {
  return (
    <div className="sticky bottom-[var(--bottom-nav,0px)] z-[45] flex justify-center border-t border-ink-200 bg-white px-4 py-2">
      <button
        type="button"
        onClick={open}
        className="min-h-11 rounded-full border border-burgundy/40 bg-white px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy hover:bg-burgundy/5"
      >
        Weer akkoord geven
      </button>
    </div>
  );
}

/** Where Tab goes from `current`, going round. From elsewhere: the first, or the last with Shift. */
export function nextInCycle<T>(items: T[], current: T | null, back: boolean): T | undefined {
  const at = items.findIndex((item) => item === current);
  if (at < 0) return back ? items.at(-1) : items[0];
  return items[(at + (back ? items.length - 1 : 1)) % items.length];
}

export function ConsentWindow({
  enforce,
  privacyHref,
  acceptAction,
  viewingAs,
}: Props & { viewingAs: boolean }) {
  const [dismissed, setDismissed] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const modal = viewingAs || !enforce;

  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!modal || dismissed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDismissed(true);
      if (e.key !== "Tab" || !panel.current) return;
      const stop = stopButton();
      const items = [...panel.current.querySelectorAll<HTMLElement>("a[href], button")];
      if (stop) items.push(stop);
      e.preventDefault();
      nextInCycle(items, document.activeElement as HTMLElement | null, e.shiftKey)?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [modal, dismissed]);

  if (dismissed && modal) return null;

  async function accept() {
    await acceptAction();
    if (!enforce) return;
    // A full load: the browser still remembers that the other pages were closed.
    const portal = `/${window.location.pathname.split("/")[1]}`;
    const next = new URLSearchParams(window.location.search).get("next");
    window.location.assign(safeNextPath(next, portal));
  }

  return (
    <div
      className={
        modal
          ? "fixed inset-0 z-[45] flex items-end justify-center bg-ink-900/40 backdrop-blur-sm sm:items-center"
          : "sticky bottom-[var(--bottom-nav,0px)] z-[45] flex justify-center"
      }
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal={modal}
        aria-labelledby="consent-title"
        tabIndex={-1}
        className={`w-full max-w-md overflow-y-auto rounded-t-lg bg-white p-6 shadow-xl outline-none ${
          modal ? "max-h-[80dvh] sm:rounded-lg" : "max-h-[55dvh] border border-ink-200"
        }`}
      >
        <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
          Voor we starten
        </p>
        <h2 id="consent-title" className="mt-2 font-serif text-xl text-ink-900">
          Gegevensgebruik akkoord
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-ink-700">
          Om je shifts, uren en betalingen goed te regelen verwerken we je
          gegevens — je naam, contactgegevens, beschikbaarheid, documenten
          en gewerkte uren.
        </p>
        <p className="mt-3 text-sm leading-relaxed text-ink-700">
          We gebruiken dit alleen voor Chef &amp; Serve planning,
          communicatie en administratie. Wij verkopen je gegevens nooit
          aan derden.
        </p>
        {viewingAs ? (
          <p className="mt-3 text-sm font-medium leading-relaxed text-ink-900">
            Je bekijkt het portaal als iemand anders. Alleen die persoon kan
            akkoord geven, na zelf in te loggen.
          </p>
        ) : enforce ? (
          <p className="mt-3 text-sm font-medium leading-relaxed text-ink-900">
            Na je akkoord kun je verder in het portaal. Een privacyverzoek doen
            of uitloggen kan ook zonder akkoord.
          </p>
        ) : null}

        <form action={accept} className="mt-5 flex flex-wrap gap-2">
          {viewingAs ? null : (
            <SubmitButton className="rounded-full bg-burgundy px-6 py-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white hover:bg-burgundy-900">
              Akkoord en doorgaan
            </SubmitButton>
          )}
          <a
            href={privacyHref}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-full border border-burgundy/40 bg-white px-6 py-3 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy hover:bg-burgundy/5"
          >
            Lees privacyverklaring
          </a>
        </form>

        <p className="mt-4 text-xs leading-relaxed text-ink-500">
          Je kunt later altijd vragen welke gegevens we van je hebben —
          sommige administratie moeten we wettelijk bewaren.
        </p>

        {modal ? (
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="mt-3 font-ui text-[10px] uppercase tracking-[0.15em] text-ink-500 hover:underline"
          >
            {viewingAs ? "Sluiten" : "(later beslissen)"}
          </button>
        ) : null}
      </div>
    </div>
  );
}
