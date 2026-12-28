import { signOut } from "@/lib/auth";
import { stopImpersonation } from "@/lib/domain/impersonation";
import { getDict } from "@/lib/i18n/get-dict";
import type { Locale } from "@/lib/i18n/locales";

import { SignOutButton } from "./SignOutButton";

/** The way out of every portal. */
export function SignOutLink({ locale = "nl" }: { locale?: Locale }) {
  const { signOut: label, signOutFailed } = getDict(locale).common;
  return (
    <SignOutButton
      label={label}
      failed={signOutFailed}
      action={async () => {
        "use server";
        // "Bekijk als" ends with the login. When that cannot be written down, the way out stays open.
        await stopImpersonation().catch((e) => console.error("[sign-out] viewing as somebody:", e));
        await signOut({ redirectTo: "/login" });
      }}
    />
  );
}
