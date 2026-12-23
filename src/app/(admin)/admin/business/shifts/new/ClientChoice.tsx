"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Select } from "@/components/forms/Fields";

/**
 * The client of a new shift. Another choice draws the page again for that client, so their address
 * and contact stand in the form. A field somebody typed in keeps its text. Without scripts, saving
 * fills in the same.
 */
export function ClientChoice({
  clients,
  chosen,
  mailId,
}: {
  clients: { id: string; companyName: string }[];
  chosen: string;
  /** The mail that stands above the form, so it stays there. */
  mailId?: string;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <>
      <Select name="clientId" required defaultValue={chosen} onChange={(e) => setPicked(e.target.value)}>
        <option value="">— Kies klant —</option>
        {clients.map((c) => (
          <option key={c.id} value={c.id}>
            {c.companyName}
          </option>
        ))}
      </Select>
      {picked === null ? null : <OpenFor clientId={picked} mailId={mailId} />}
    </>
  );
}

function OpenFor({ clientId, mailId }: { clientId: string; mailId?: string }) {
  const router = useRouter();
  useEffect(() => {
    const query = new URLSearchParams({ clientId, ...(mailId && { bericht: mailId }) });
    router.replace(`/admin/business/shifts/new?${query}`, { scroll: false });
  }, [router, clientId, mailId]);
  return null;
}
