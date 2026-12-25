"use client";

import { usePathname } from "next/navigation";
import { useSyncExternalStore } from "react";

import { ErrorHelp, type PageError } from "@/components/ErrorHelp";
import { asLocale, DEFAULT_LOCALE, LOCALE_COOKIE } from "@/lib/i18n/locales";

/** This page stands outside the chef portal, where the chosen language is known. The cookie has it too. */
const chosenLocale = () => asLocale(document.cookie.split("; ").find((c) => c.startsWith(`${LOCALE_COOKIE}=`))?.split("=")[1]);
const never = () => () => {};

/** For the site and the login pages, and for a portal when its layout or menu fails. */
export default function SiteError(props: PageError) {
  const portal = usePathname()?.match(/^\/(admin|chef|client)(?=\/|$)/)?.[0];
  const chosen = useSyncExternalStore(never, chosenLocale, () => DEFAULT_LOCALE);
  return (
    <section className="px-4 py-20">
      <ErrorHelp {...props} home={portal ?? "/"} locale={portal === "/chef" ? chosen : DEFAULT_LOCALE} />
    </section>
  );
}
