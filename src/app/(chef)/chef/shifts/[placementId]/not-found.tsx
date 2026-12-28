/**
 * This shift is not there for this chef (any more). The loading page is sent before that is known, so
 * the answer is 200 and the service worker does not see it: the page takes its own copy off the phone.
 */
import Link from "next/link";

import { btnClass } from "@/components/forms/Fields";
import { getI18n } from "@/lib/i18n/server";

import { ForgetCopy } from "./ForgetCopy";

export default async function ShiftGone() {
  const { dict: t } = await getI18n();
  return (
    <div className="max-w-xl">
      <ForgetCopy />
      <h1 className="font-serif text-3xl text-ink-900">{t.shiftDetail.gone.title}</h1>
      <p className="mt-3 text-sm text-ink-700">{t.shiftDetail.gone.body}</p>
      <Link href="/chef/shifts" className={`${btnClass} mt-6 inline-flex min-h-11 items-center`}>
        {t.shiftDetail.gone.link}
      </Link>
    </div>
  );
}
