/**
 * /admin/assistant — the owner assistant's dashboard channel. Owner / super_admin only.
 * The one screen that says why the assistant does not answer and what to do about it.
 */
import Link from "next/link";

import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";
import { hasAssistant } from "@/lib/ai/config";
import { aiReady } from "@/lib/ai/read-model/assistant-ready";
import { AssistantChat } from "@/components/ai/AssistantChat";
import { listFacts } from "@/lib/domain/facts";
import { isImpersonating } from "@/lib/domain/impersonation";

import { retryAssistant } from "./actions";

export const metadata = { title: "Assistent", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function AssistantPage() {
  // owner + super_admin only (assistant.use is owner-only; super_admin bypasses).
  const session = await requirePermission("assistant", "use");
  const me = { userId: session.user.id, rights: await effectivePermissionKeys(session) };
  const waiting = (await isImpersonating()) ? 0 : (await listFacts({ status: "proposed" }, me)).length;
  const state = await aiReady();
  const isOff = !state.ready && state.reason === "off";
  const problem = !state.ready
    ? state.detail
    : hasAssistant("owner")
      ? null
      : "De assistent staat niet aan voor de eigenaar (AI_AUDIENCE).";
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        <h1 className="font-serif text-2xl text-ink-900">Assistent</h1>
        <p className="mt-1 text-sm text-ink-500">
          Je persoonlijke assistent. Vraag om data of een actie — bij acties die iets versturen of
          goedkeuren vraag ik eerst je bevestiging.
        </p>
      </div>
      {problem ? (
        <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-ink-900">
          <p>{problem}</p>
          {!state.ready && state.reason === "blocked" ? (
            <form action={retryAssistant} className="mt-3">
              <button type="submit" className="rounded-md bg-ink-900 px-3 py-1.5 text-sm text-white">
                Probeer opnieuw
              </button>
            </form>
          ) : null}
        </div>
      ) : null}
      <p className="text-sm">
        <Link href="/admin/assistant/geheugen" className="text-burgundy underline-offset-4 hover:underline">
          Wat ik weet
        </Link>
        {waiting > 0 ? <span className="text-ink-700"> · {waiting === 1 ? "1 voorstel wacht" : `${waiting} voorstellen wachten`} op je antwoord</span> : null}
        <span className="text-ink-700"> · </span>
        <Link href="/admin/assistant/acties" className="text-burgundy underline-offset-4 hover:underline">
          Wat deed de assistent
        </Link>
      </p>
      {isOff || !hasAssistant("owner") ? null : <AssistantChat />}
    </div>
  );
}
