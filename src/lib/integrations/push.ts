/**
 * Web Push delivery: one outbox row (`web_push`) to every phone of its receiver(s), over the
 * Web Push protocol (VAPID-signed, encrypted by the `web-push` package).
 */
import { and, inArray, isNull } from "drizzle-orm";
import webpush from "web-push";

import { db } from "@/lib/db/client";
import { pushSubscriptions, type PushSubscriptionRow } from "@/lib/db/schema";
import { pruneDeadSubscription } from "@/lib/domain/push-subscriptions";
import { env } from "@/lib/env";
import { drainChannel, type Delivery } from "@/lib/integrations/outbox";
import { shouldSendToUser } from "@/lib/integrations/prefs";

type PushPayload = {
  /** one receiver (notify.push) */
  userId?: string;
  /** many receivers (board.new_post) */
  userIds?: string[];
  title: string;
  body?: string;
  url?: string;
  type?: string;
};

export type ChannelSetup = { state: "on" } | { state: "off" | "broken"; reason: string };

/** Switched on, off, or switched on with a key missing. */
export function pushSetup(): ChannelSetup {
  if (process.env.WEB_PUSH_ENABLED !== "true") {
    return { state: "off", reason: "WEB_PUSH_ENABLED staat niet aan" };
  }
  const missing = (["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"] as const).filter((k) => !env[k]);
  if (missing.length > 0) return { state: "broken", reason: `${missing.join(", ")} ontbreekt` };
  return { state: "on" };
}

/** Send to one phone. `gone` = the browser dropped this address; it will never work again. */
async function sendToPhone(phone: PushSubscriptionRow, message: string): Promise<"sent" | "gone"> {
  // The address comes from a browser: only https, and (below) no detour to another address.
  if (!phone.endpoint.startsWith("https://")) throw new Error("Het adres van deze telefoon klopt niet");
  const request = webpush.generateRequestDetails(
    { endpoint: phone.endpoint, keys: { p256dh: phone.p256dh, auth: phone.auth } },
    message,
    {
      vapidDetails: {
        subject: env.VAPID_SUBJECT!,
        publicKey: env.VAPID_PUBLIC_KEY!,
        privateKey: env.VAPID_PRIVATE_KEY!,
      },
    },
  );
  const headers = new Headers(
    Object.entries(request.headers).map(([k, v]): [string, string] => [k, String(v)]),
  );
  headers.delete("Content-Length"); // fetch sets it
  const res = await fetch(request.endpoint, {
    method: request.method,
    headers,
    body: new Uint8Array(request.body),
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (res.ok) return "sent";
  if (res.status === 404 || res.status === 410) {
    await pruneDeadSubscription(phone.endpoint);
    return "gone";
  }
  throw new Error(`De pushdienst antwoordde met HTTP ${res.status}`);
}

async function deliverPush(payload: PushPayload): Promise<Delivery> {
  const receivers = payload.userIds ?? (payload.userId ? [payload.userId] : []);
  const phones = receivers.length
    ? await db
        .select()
        .from(pushSubscriptions)
        .where(and(inArray(pushSubscriptions.userId, receivers), isNull(pushSubscriptions.disabledAt)))
    : [];
  const wanted = new Set<string>();
  for (const userId of new Set(phones.map((p) => p.userId))) {
    if (await shouldSendToUser(userId, `push:${payload.type ?? "all"}`)) wanted.add(userId);
  }

  const message = JSON.stringify({
    title: payload.title,
    body: payload.body ?? "",
    url: payload.url ?? "/chef",
    tag: payload.type,
  });
  if (phones.length > 0 && wanted.size === 0) return { result: "skipped", reason: "De ontvanger wil dit bericht niet." };
  const results = await Promise.allSettled(
    phones.filter((p) => wanted.has(p.userId)).map((p) => sendToPhone(p, message)),
  );

  // One phone reached is enough: a second attempt would buzz that phone again.
  if (results.some((r) => r.status === "fulfilled" && r.value === "sent")) return { result: "sent" };
  const refused = results.find((r) => r.status === "rejected");
  if (refused) return { result: "failed", reason: (refused.reason as Error).message };
  return { result: "skipped", reason: "De ontvanger heeft geen telefoon aangemeld voor meldingen." };
}

export function drainPush() {
  return drainChannel("web_push", (row) => deliverPush(row.payloadJson as PushPayload));
}
