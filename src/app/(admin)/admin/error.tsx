"use client";

import { ErrorHelp, type PageError } from "@/components/ErrorHelp";

/** When an office page or button fails. The menu around it stays. */
export default function AdminError(props: PageError) {
  return <ErrorHelp {...props} home="/admin" codeLabel="Meldcode" />;
}
