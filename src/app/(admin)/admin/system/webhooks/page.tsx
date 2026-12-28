import { desc } from "drizzle-orm";
import Link from "next/link";

import { db } from "@/lib/db/client";
import { webhooksReceived } from "@/lib/db/schema";
import { formatDutchStamp } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { handleJotformWebhook, type IntakeKind } from "@/lib/intake/handler";
import { requirePermission } from "@/lib/permissions";

import { TestWebhookButton } from "./_components/TestWebhookButton";
import { sourceLabel } from "./source-label";

export const metadata = { title: "Webhooks" };

/** The fields of the old forms, filled in with nobody's data. */
const SAMPLE: Record<IntakeKind, Record<string, string>> = {
  chef: {
    q3_naam: "Test chef",
    q4_email: "test-chef@example.com",
    q6_stad: "Amsterdam",
    q7_vakniveau: "souschef",
    q8_segmenten: "fine_dining, hotel",
    q9_ervaring: "8",
  },
  client: {
    q3_bedrijfsnaam: "Test restaurant",
    q4_contactpersoon: "Test contact",
    q5_email: "test-client@example.com",
    q7_stad: "Amsterdam",
    q8_segment: "fine_dining",
    q9_aanvraag: "Souschef nodig voor zaterdagavond, brigade van 4.",
  },
};

async function sendTest(kind: IntakeKind): Promise<{ ok: boolean }> {
  "use server";
  await requirePermission("webhooks", "replay");
  if (!env.JOTFORM_WEBHOOK_SECRET || !Object.hasOwn(SAMPLE, kind)) return { ok: false };
  // Past the address with the key: that key never goes to a browser.
  const answer = await handleJotformWebhook(
    new Request("https://internal/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ submissionID: `test-${kind}-${Date.now()}`, ...SAMPLE[kind] }),
    }),
    kind,
  );
  return { ok: answer.ok };
}

export default async function WebhooksListPage() {
  await requirePermission("webhooks", "read");

  const rows = await db
    .select()
    .from(webhooksReceived)
    .orderBy(desc(webhooksReceived.createdAt))
    .limit(100);

  return (
    <div className="mx-auto max-w-5xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        System
      </p>
      <h1 className="mt-3 font-serif text-4xl text-ink-900 md:text-5xl">
        Webhooks
      </h1>
      <p className="mt-4 text-sm text-ink-700 md:text-base">
        Berichten die andere systemen ons stuurden, de laatste honderd. Klik door om te zien wat erin stond of om het
        opnieuw te verwerken.
      </p>

      {env.JOTFORM_WEBHOOK_SECRET ? (
        <div className="mt-6 flex flex-wrap items-start gap-4 rounded-lg border border-ink-200 bg-bg-gray p-4">
          <div className="min-w-[200px] flex-1">
            <p className="font-ui text-[10px] uppercase tracking-[0.18em] text-burgundy">Oud formulier testen</p>
            <p className="mt-1 text-xs text-ink-700">
              Zet een verzonnen aanvraag in de inbox. Het kantoor krijgt er ook een mail van.
            </p>
          </div>
          <TestWebhookButton label="Test chef" send={sendTest.bind(null, "chef")} />
          <TestWebhookButton label="Test klant" send={sendTest.bind(null, "client")} />
        </div>
      ) : null}

      {rows.length === 0 ? (
        <div className="mt-10 rounded-lg border border-ink-200 bg-white p-10 text-center">
          <p className="font-serif text-xl text-ink-900">Nog geen webhooks</p>
          <p className="mt-2 text-sm text-ink-500">Wat andere systemen sturen, verschijnt hier vanzelf.</p>
        </div>
      ) : (
        <div className="mt-8 overflow-x-auto rounded-lg border border-ink-200 bg-white">
          <table className="w-full">
            <thead className="bg-bg-gray text-left">
              <tr>
                <Th>Ontvangen</Th>
                <Th>Source</Th>
                <Th>Kind</Th>
                <Th>Verwerkt</Th>
                <Th>Signature</Th>
                <Th>Actie</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const payloadObj = (r.payload ?? {}) as Record<string, unknown>;
                const kind =
                  typeof payloadObj.kind === "string" ? payloadObj.kind : "—";
                return (
                  <tr
                    key={r.id}
                    className={i < rows.length - 1 ? "border-b border-ink-200" : ""}
                  >
                    <td className="px-4 py-3 text-xs text-ink-700">
                      {formatDutchStamp(r.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-xs text-ink-700">
                      {sourceLabel(r.source)}
                    </td>
                    <td className="px-4 py-3 text-xs text-ink-700">{kind}</td>
                    <td className="px-4 py-3 text-xs text-ink-700">
                      {r.processedAt
                        ? formatDutchStamp(r.processedAt).slice(-8)
                        : "—"}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {r.signatureValid === null ? (
                        <span className="text-ink-500">n/a</span>
                      ) : r.signatureValid ? (
                        <span className="text-emerald-700">✓</span>
                      ) : (
                        <span className="text-red-700">✗</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <Link
                        href={`/admin/system/webhooks/${r.id}`}
                        className="font-ui text-[10px] uppercase tracking-[0.15em] text-burgundy hover:underline"
                      >
                        Bekijk →
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th className="px-4 py-3 font-ui text-[10px] uppercase tracking-[0.2em] text-burgundy">
      {children}
    </th>
  );
}
