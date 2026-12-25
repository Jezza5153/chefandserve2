/** Where somebody came from, in words. */
import type { Origin } from "@/lib/db/schema";

/** `origin.how`: how somebody says they found us, or what the office picked. */
export const FOUND_US: Record<string, string> = {
  google: "Google",
  ai: "AI-assistent",
  aanbeveling: "Aanbeveling",
  social: "Sociale media",
  eerder_gewerkt: "Eerder samengewerkt",
  telefoon: "Telefoon",
  anders: "Anders",
};

/** "pagina Chef inhuren, vanaf google.nl, noemt zelf: Google", or null when we do not know. */
export function originText(origin: Origin | null | undefined): string | null {
  if (!origin) return null;
  const page = origin.landing?.split(/[?#]/)[0]!.replace(/^\/+|\/+$/g, "").replace(/-/g, " ");
  const advert = [origin.utm_source, origin.utm_medium].filter(Boolean).join(" / ");
  const parts = [
    origin.landing && (page ? `pagina ${page.charAt(0).toUpperCase()}${page.slice(1)}` : "de voorpagina"),
    origin.referrer && `vanaf ${origin.referrer}`,
    advert && `via ${advert}`,
    origin.utm_campaign && `campagne ${origin.utm_campaign}`,
  ].filter(Boolean);
  const how = origin.how && (FOUND_US[origin.how] ?? origin.how);
  // The screens say "Kwam binnen via" in front of it, so an answer on its own needs no words around it.
  if (how) parts.push(parts.length > 0 ? `noemt zelf: ${how}` : how);
  return parts.join(", ") || null;
}

/** `source` of an application or request. */
const SOURCES: Record<string, string> = {
  client_portal: "het klantportaal",
  native_request: "het aanvraagformulier",
  native_contact: "het contactformulier",
  native_apply: "het sollicitatieformulier",
  jotform: "het oude formulier",
  manual: "kantoor",
};
export const sourceText = (source: string) => SOURCES[source] ?? source;
