"use client";

import { ErrorHelp, type PageError } from "@/components/ErrorHelp";
import { useLocale } from "@/lib/i18n/LocaleProvider";

/** When a page of the chef portal fails. The menu around it stays. */
export default function ChefError(props: PageError) {
  return <ErrorHelp {...props} home="/chef" locale={useLocale()} />;
}
