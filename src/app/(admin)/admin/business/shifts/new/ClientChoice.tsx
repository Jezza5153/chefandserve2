"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Select } from "@/components/forms/Fields";

/**
 * The client of a new shift. Another choice draws the page again for that client, so their address
 * and contact stand in the form. A field somebody typed in keeps its text. Without scripts, saving
 * fills in the same.
 */
export function ClientChoice({ clients, chosen }: { clients: { id: string; companyName: string }[]; chosen: string }) {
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
      {picked === null ? null : <OpenFor clientId={picked} />}
    </>
  );
}

function OpenFor({ clientId }: { clientId: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(`/admin/business/shifts/new?clientId=${encodeURIComponent(clientId)}`, { scroll: false });
  }, [router, clientId]);
  return null;
}
