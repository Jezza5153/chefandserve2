/**
 * WhatsApp delivery: one outbox row (`whatsapp`) to the chef's phone, as an approved template
 * through sent.dm (`@/lib/whatsapp`).
 */
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs } from "@/lib/db/schema";
import { drainChannel, type Delivery } from "@/lib/integrations/outbox";
import { shouldSendToUser } from "@/lib/integrations/prefs";
import type { ChannelSetup } from "@/lib/integrations/push";
import { sendWhatsAppTemplate, whatsAppConfigured, type WhatsAppTransport } from "@/lib/whatsapp";
import type { WaTemplateKey } from "@/lib/whatsapp-templates";

type WhatsAppPayload = {
  userId: string;
  template: WaTemplateKey;
  params: Record<string, string | number>;
  type?: string;
};

/** Switched on, off, or switched on with the key missing. */
export function whatsAppSetup(): ChannelSetup {
  if (process.env.CHEF_WHATSAPP_ENABLED !== "true") {
    return { state: "off", reason: "CHEF_WHATSAPP_ENABLED staat niet aan" };
  }
  if (!whatsAppConfigured()) return { state: "broken", reason: "SENT_DM_API_KEY ontbreekt" };
  return { state: "on" };
}

/** A number as people type it ("06-…", "0031 6…", "+31 (0)6…") in the form WhatsApp wants. */
export function internationalNumber(typed: string): string | null {
  const bare = typed
    .replace("(0)", "")
    .replace(/[^\d+]/g, "")
    .replace(/^00/, "+")
    .replace(/^0|^(?=6\d{8}$)/, "+31")
    .replace(/^\+?310/, "+31");
  const number = bare.startsWith("+") ? bare : `+${bare}`;
  return /^\+[1-9]\d{8,14}$/.test(number) ? number : null;
}

/**
 * With a time limit, so a silent sent.dm does not hold up the round. The key makes a second
 * attempt harmless when the first did arrive and only its answer got lost (kept for 24 hours).
 */
const transport =
  (messageId: string): WhatsAppTransport =>
  async ({ url, headers, body }) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": messageId },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };

async function deliverWhatsApp(messageId: string, p: WhatsAppPayload): Promise<Delivery> {
  if (!(await shouldSendToUser(p.userId, `whatsapp:${p.type ?? "all"}`))) {
    return { result: "skipped", reason: "De ontvanger wil dit bericht niet." };
  }
  const [chef] = await db
    .select({ phone: chefs.phone, whatsappEnabled: chefs.whatsappEnabled })
    .from(chefs)
    .where(eq(chefs.userId, p.userId))
    .limit(1);
  // The OWNER decides per chef who gets WhatsApp (CHEF-15); chefs cannot opt out.
  if (!chef?.whatsappEnabled) return { result: "skipped", reason: "WhatsApp staat uit voor deze chef." };
  const number = chef.phone ? internationalNumber(chef.phone) : null;
  if (!number) return { result: "skipped", reason: "Er staat geen bruikbaar telefoonnummer bij deze chef." };

  const sent = await sendWhatsAppTemplate({
    key: p.template,
    to: [number],
    params: p.params,
    transport: transport(messageId),
  });
  return sent.ok ? { result: "sent" } : { result: "failed", reason: sent.error };
}

export function drainWhatsApp() {
  return drainChannel("whatsapp", (row) => deliverWhatsApp(row.id, row.payloadJson as WhatsAppPayload));
}
