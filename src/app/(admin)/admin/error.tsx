"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition } from "react";

import { btnClass, btnSecondaryClass } from "@/components/forms/Fields";

/**
 * When an office page or button fails. The menu around it stays. The error itself is in the log under
 * `digest`; its text can hold names or queries and is not shown.
 */
export default function AdminError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  return (
    <div role="alert" className="mx-auto max-w-xl rounded-lg border border-ink-200 bg-white p-6">
      <h1 className="font-serif text-2xl text-ink-900">Er ging iets mis aan onze kant</h1>
      <p className="mt-3 text-sm text-ink-700">
        Drukte je net op een knop? Kijk dan eerst of het toch is gelukt, voordat je het nog eens doet.
      </p>
      <div className="mt-5 flex flex-wrap gap-3">
        <button
          type="button"
          className={btnClass}
          onClick={() =>
            startTransition(() => {
              router.refresh();
              reset();
            })
          }
        >
          Probeer opnieuw
        </button>
        <Link href="/admin" className={btnSecondaryClass}>
          Naar het begin
        </Link>
      </div>
      {error.digest ? (
        <p className="mt-5 text-xs text-ink-500">Blijft het misgaan? Geef dan deze code door aan de beheerder. Meldcode: {error.digest}</p>
      ) : null}
    </div>
  );
}
