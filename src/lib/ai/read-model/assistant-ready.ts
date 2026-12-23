/**
 * Can the assistant answer a question right now, and is it there for this person? The only place
 * that decides: every route that calls a model asks `aiReady()`, every screen with a chat button
 * asks `assistantReady()`.
 */
import { cache } from "react";

import { breakerOpen } from "@/lib/ai/circuit-breaker";
import { assistantSetupProblem, audienceOf, hasAssistant, type Audience } from "@/lib/ai/config";
import { checkAiBudget, maybeNotifyAiBudget } from "@/lib/ai/read-model/ai-usage";
import { supplierBlock } from "@/lib/ai/supplier-block";
import { hasOpenCard } from "@/lib/ai/runtime/store";
import { consentMissing } from "@/lib/consent";
import { formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { loggedIn } from "@/lib/permissions";

export type AiState =
  | { ready: true }
  | {
      ready: false;
      /** off: until the settings change · blocked: until somebody tops up or renews the key, or our
       *  month at the supplier is over · busy and budget pass by themselves. */
      reason: "off" | "blocked" | "busy" | "budget";
      /** For whoever asks a question. */
      message: string;
      /** For the office: what is wrong and what to do. */
      detail: string;
    };

const no = (reason: "off" | "blocked" | "busy" | "budget", message: string, detail: string): AiState => ({
  ready: false,
  reason,
  message,
  detail,
});

/**
 * Settings, credit, outages and budget. Without a person, for work that runs by itself.
 * Looked up once per page view; a route that calls a model looks again every time.
 */
export const aiReady = cache(async (): Promise<AiState> => {
  const problem = assistantSetupProblem();
  if (problem) return no("off", "De assistent staat uit.", problem);

  const block = await supplierBlock();
  if (block) {
    const since = `${formatDutchDay(block.since, { day: "numeric", month: "long" })} om ${formatDutchTime(block.since)}`;
    const detail = {
      no_credit: `Sinds ${since} is het tegoed voor het taalmodel op. Vul het aan bij de leverancier en klik daarna op "Probeer opnieuw".`,
      bad_key: `Sinds ${since} werkt de sleutel van het taalmodel niet meer. Zet er een nieuwe in, of klik op "Probeer opnieuw" als de sleutel weer werkt.`,
      over_budget: `Sinds ${since} is het maandbudget van de assistent op. Verhoog de limiet bij de leverancier en klik op "Probeer opnieuw", of wacht tot de nieuwe maand.`,
    };
    return no("blocked", "De assistent is tijdelijk niet beschikbaar.", detail[block.reason]);
  }

  if (await breakerOpen()) {
    return no(
      "busy",
      "Het is nu druk. Probeer het over een paar minuten opnieuw.",
      "Het taalmodel gaf een paar fouten achter elkaar. Over een paar minuten gaat de assistent vanzelf verder.",
    );
  }

  const budget = await checkAiBudget(new Date());
  await maybeNotifyAiBudget(budget);
  if (budget.limited) {
    const text = "Het budget van de assistent is voor vandaag op. Morgen kun je weer vragen stellen.";
    return no("budget", text, text);
  }
  return { ready: true };
});

/**
 * The chat button and the question chips: is there an assistant for whoever is logged in?
 * `here` is who the chat on this side of the site is for. An administrator who looks along in a
 * portal is not one of its users and sees no button there.
 */
export function assistantReady(here: readonly Audience[] = ["owner", "planner"]): Promise<boolean> {
  return readyFor(here.join());
}
/** As text, because `cache()` sees every new list as another question. */
const readyFor = cache(async (list: string): Promise<boolean> => {
  const here = list.split(",") as Audience[];
  const user = (await loggedIn())?.user;
  const audience = user ? audienceOf(user) : null;
  if (!user || !audience || !here.includes(audience) || !hasAssistant(audience)) return false;
  if (await consentMissing(user)) return false;
  const state = await aiReady();
  // Somebody can still decide about an action that is waiting, so the way to it stays open.
  return state.ready || (state.reason !== "off" && (await hasOpenCard({ userId: user.id, surface: audience })));
});
