/** Sending a public form from the browser. No db / next imports. */

export type SubmitResult =
  | { ok: true; submissionId: string }
  | { ok: false; error: string; fieldErrors?: Record<string, string> };

export type SendOutcome =
  | { done: true }
  | { done: false; fieldErrors: Record<string, string> }
  | { done: false; message: string };

const KEPT = "Alles wat is ingevuld staat er nog.";

/**
 * Never throws. A rejected server action inside a React transition replaces the page with an
 * error screen, and everything typed goes with it.
 */
export async function sendForm(send: () => Promise<SubmitResult>): Promise<SendOutcome> {
  try {
    const res = await send();
    if (res.ok) return { done: true };
    if (res.fieldErrors) return { done: false, fieldErrors: res.fieldErrors };
    if (res.error === "rate_limited") {
      return {
        done: false,
        message: `Er zijn te veel berichten achter elkaar verstuurd. ${KEPT} Probeer het over een uur opnieuw.`,
      };
    }
  } catch {
    // No connection, or the server failed: the same answer as any other failure.
  }
  return {
    done: false,
    message: `Versturen is niet gelukt. ${KEPT} Controleer de verbinding en probeer het opnieuw.`,
  };
}
