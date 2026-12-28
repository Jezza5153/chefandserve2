import { btnSecondaryClass } from "@/components/forms/Fields";
import type { users } from "@/lib/db/schema";

/** Under the portal access of a chef or client: the way back after the access was withdrawn. */
export function GiveAccessBack({
  record,
  login,
  giveBack,
}: {
  record: { email: string | null; deletedAt: Date | null };
  login: Pick<typeof users.$inferSelect, "status" | "email"> | null | undefined;
  giveBack: () => Promise<void>;
}) {
  // Somebody whose details were erased has a closed login too, and no address any more.
  if (login?.status !== "disabled" || !record.email || record.deletedAt) return null;
  return (
    <form action={giveBack} className="mt-3 flex flex-wrap items-center gap-3">
      <button type="submit" className={btnSecondaryClass}>
        Toegang teruggeven
      </button>
      <span className="text-sm text-ink-600">Inloggen kan dan weer. {login.email} krijgt de welkomstmail opnieuw.</span>
    </form>
  );
}
