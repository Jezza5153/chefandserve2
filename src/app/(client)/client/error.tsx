"use client";

import { ErrorHelp, type PageError } from "@/components/ErrorHelp";

/** When a page of the client portal fails. The menu around it stays. */
export default function ClientError(props: PageError) {
  return <ErrorHelp {...props} home="/client" />;
}
