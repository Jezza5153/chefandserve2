import { isNotToldWhy, type ShiftNewsReport } from "@/lib/domain/shift-news";
import { answerUrl, type Answer } from "@/lib/portal-answers";

import { SHIFT_ANSWERS } from "../../answers";

/** The answers on the page of one shift: the shared ones, and what only a button here can say. */
export const PAGE_ANSWERS = {
  ...SHIFT_ANSWERS,
  "cancel-completed": {
    tone: "refused",
    text: "Er is niets veranderd: deze dienst is afgerond en kan niet meer worden geannuleerd. Is er niet gewerkt? Laat dan de uren vervallen bij Uren. Dan wordt er niets uitbetaald en niets gefactureerd.",
  },
  "cancel-has-hours": {
    tone: "refused",
    text: "Er is niets veranderd: er staan al uren op deze dienst, en die zouden verloren gaan. Zet eerst de uren recht. Is er niet gewerkt? Laat de uren vervallen bij Uren, daarna kun je de dienst hier annuleren.",
  },
  "chef-off": { tone: "done", text: "Deze chef staat niet meer op de dienst." },
  "confirmation-sent": { tone: "done", text: "De bevestiging is opnieuw naar de klant gemaild." },
  "confirmation-not-mailed": {
    tone: "attention",
    text: "Er is geen mail naar de klant gegaan: er is geen mailadres bekend, de klant heeft deze mail uitgezet, of de mail werd geweigerd. Kijk bij de klantgegevens, of bel de klant.",
  },
  "confirmation-refused": {
    tone: "refused",
    text: "Er is niets gestuurd: opnieuw sturen kan alleen voor een bevestigde chef, en tot de dienst begint.",
  },
  "comment-twice": {
    tone: "attention",
    text: "Dit bericht staat er al: hetzelfde bericht is minder dan twee minuten geleden geplaatst. Het is niet nog een keer gestuurd.",
  },
} as const satisfies Record<string, Answer>;

export type PageAnswerCode = keyof typeof PAGE_ANSWERS;

/**
 * Where a refused proposal goes, from every screen. Whoever cannot come that day is in no list of
 * matches, so the page of the shift gets the chef along, and says what it is.
 */
export const refusedUrl = (shiftId: string, chefId: string) =>
  `${answerUrl(`/admin/business/shifts/${shiftId}`, PAGE_ANSWERS, "geblokkeerd")}&chef=${chefId}`;

/** Take the report along to the next page. Ids only: names do not belong in an address. */
export function withNews(url: string, { told, notTold }: ShiftNewsReport): string {
  const query = new URLSearchParams(url.split("?")[1]);
  if (told.length > 0) query.set("told", told.map((p) => p.id).join(" "));
  if (notTold.length > 0) query.set("missed", notTold.map((p) => `${p.id}.${p.why}`).join(" "));
  return `${url.split("?")[0]}?${query}`;
}

type Known = ShiftNewsReport["told"][number];

/** Read it back. Only for people who belong to this shift; the rest of the address counts for nothing. */
export function newsFrom(query: { told?: string; missed?: string }, people: Known[]): ShiftNewsReport {
  const known = (id: string | undefined) => people.filter((p) => p.id === id);
  const words = (value: unknown) => (typeof value === "string" ? value.split(" ") : []);
  return {
    told: words(query.told).flatMap(known),
    notTold: words(query.missed).flatMap((entry) => {
      const [id, why = ""] = entry.split(".");
      return isNotToldWhy(why) ? known(id).map((p) => ({ ...p, why })) : [];
    }),
  };
}
