/** Settings for the operations tests. Import this first: `src/lib/env.ts` reads them once. */
import webpush from "web-push";

import "../_support/preload";

const vapid = webpush.generateVAPIDKeys();
export const CRON_SECRET = "test-cron-secret-0123456789";
Object.assign(process.env, {
  CRON_SECRET,
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: "mailto:test@test.invalid",
  SENT_DM_API_KEY: "test-sent-key",
});

export const cronRequest = (path = "x") =>
  new Request(`https://app.test.invalid/api/cron/${path}`, {
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });

// The test database answers one call at a time; calls side by side get each other's rows.
const answer = globalThis.fetch;
let turn: Promise<unknown> = Promise.resolve();
globalThis.fetch = ((url: string, init?: RequestInit) => {
  if (!new Headers(init?.headers).has("Neon-Connection-String")) return answer(url, init);
  const mine = turn.then(() => answer(url, init));
  turn = mine.catch(() => undefined);
  return mine;
}) as typeof fetch;
