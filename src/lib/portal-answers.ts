/**
 * What a button in the office did, in words. The action sends the browser to `answerUrl(...)` and the
 * page shows `shownAnswer(...)`. A code without a sentence does not compile, and never shows as a code.
 *
 * PORTAL_ANSWERS is shared by the chef and the client page. The other office pages have theirs in
 * `app/(admin)/admin/business/answers.ts`.
 */
export type Answer = {
  /** `done`: it worked. `attention`: it worked, and there is still something to do. `refused`: nothing changed. */
  tone: "done" | "attention" | "refused";
  text: string;
};

/** `path` with the answer to show there: `?err=` when it was refused, `?ok=` otherwise. */
export function answerUrl<M extends Record<string, Answer>>(path: string, answers: M, code: keyof M & string): string {
  return `${path}${path.includes("?") ? "&" : "?"}${answers[code]!.tone === "refused" ? "err" : "ok"}=${code}`;
}

export function shownAnswer(answers: Record<string, Answer>, query: { ok?: string; err?: string }): Answer | null {
  const code = String(query.err ?? query.ok ?? "");
  return Object.hasOwn(answers, code) ? answers[code]! : null;
}

export const PORTAL_ANSWERS = {
  saved: { tone: "done", text: "Opgeslagen." },
  added: { tone: "done", text: "Toegevoegd. Uitnodigen kan hieronder." },
  just_changed: { tone: "refused", text: "Niet opgeslagen: iemand anders wijzigde dit net ook. Kijk hoe het nu staat en probeer het opnieuw." },

  // The login
  invited: {
    tone: "attention",
    text: "Het account is aangemaakt, maar inloggen kan nog niet. Klik bij de portaaltoegang op 'Activeer' om toegang te geven en de welkomstmail te sturen.",
  },
  activated_sent: { tone: "done", text: "Het account is actief en de welkomstmail is verstuurd." },
  activated_no_email: {
    tone: "attention",
    text: "De welkomstmail is niet verstuurd. Het account is wel actief: inloggen kan. Controleer het e-mailadres en geef het zelf door.",
  },
  activated_colleague: {
    tone: "attention",
    text: "Het account is actief: inloggen kan. Een collega krijgt hierover geen mail, dus laat het zelf weten.",
  },
  already_active: { tone: "done", text: "Dit account was al actief. Er is geen nieuwe mail verstuurd." },
  disabled: { tone: "done", text: "De toegang is ingetrokken. Inloggen kan niet meer." },
  no_email: { tone: "refused", text: "Er is geen account aangemaakt: er staat geen e-mailadres. Vul het in en sla het op." },
  login_taken: { tone: "refused", text: "Er is geen account aangemaakt: dit e-mailadres hoort al bij de login van iemand anders." },
  invite_failed: { tone: "refused", text: "Er is geen account aangemaakt. Probeer het opnieuw." },
  viewing_as: { tone: "refused", text: "Er is niets veranderd: dit kan niet terwijl je met iemand meekijkt. Stop daar eerst mee." },
  access_withdrawn: {
    tone: "refused",
    text: "Er is geen toegang gegeven: die is ingetrokken. Teruggeven kan bij de portaaltoegang, met de knop 'Toegang teruggeven'.",
  },
  activate_failed: { tone: "refused", text: "Activeren is niet gelukt: er is geen account meer. Nodig opnieuw uit." },

  // Looking along as somebody else
  view_as_gone: { tone: "refused", text: "Meekijken is niet gestart: deze gebruiker bestaat niet (meer)." },
  view_as_inactive: { tone: "refused", text: "Meekijken is niet gestart: dit account is niet actief. Activeer het eerst." },
  view_as_not_allowed: { tone: "refused", text: "Meekijken is niet gestart: als jezelf of als een andere beheerder kan het niet." },
  view_as_elsewhere: { tone: "refused", text: "Meekijken is niet gestart: de vraag kwam niet van deze pagina. Probeer het hier opnieuw." },

  // What a chef or client asked to change
  "change-approved": { tone: "done", text: "Wijziging doorgevoerd." },
  "change-agreed": { tone: "attention", text: "Akkoord gegeven. Er is nog niets veranderd: pas het nu zelf aan." },
  "change-rejected": { tone: "done", text: "Verzoek afgewezen. Er is niets veranderd." },
  "request-gone": { tone: "refused", text: "Er is niets veranderd: dit verzoek is al behandeld of bestaat niet meer." },
  "ongeldig-vakniveau": { tone: "refused", text: "Er is niets veranderd: het gevraagde vakniveau bestaat niet." },
  "ongeldig-emailadres": { tone: "refused", text: "Er is niets veranderd: het nieuwe e-mailadres klopt niet." },
  "emailadres-in-gebruik": { tone: "refused", text: "Er is niets veranderd: dat e-mailadres is al in gebruik." },

  // What was read from a CV
  "cv-saved": { tone: "done", text: "Overgenomen in het profiel." },
  "cv-requested": { tone: "attention", text: "Er staat nu een wijzigingsverzoek klaar. Keur het hieronder goed om het door te voeren." },
  "cv-dismissed": { tone: "done", text: "Voorstel weggelegd. Er is niets veranderd." },
  "cv-gone": { tone: "refused", text: "Er is niets veranderd: dit voorstel is al behandeld." },

  // Asking a chef for missing details
  data_asked: { tone: "done", text: "De vraag om de ontbrekende gegevens is gemaild." },
  data_noted: { tone: "attention", text: "Het verzoek is vastgelegd. Er gaat geen mail uit: bel of app zelf." },
  data_not_sent: { tone: "refused", text: "De vraag is niet verstuurd. Controleer het e-mailadres en probeer het opnieuw." },

  // The smaller forms
  document_deleted: { tone: "done", text: "Document verwijderd." },
  document_gone: { tone: "refused", text: "Er is niets verwijderd: dit document bestaat niet meer." },
  whatsapp_on: { tone: "done", text: "Deze chef krijgt vanaf nu WhatsApp-meldingen." },
  whatsapp_off: { tone: "done", text: "Deze chef krijgt geen WhatsApp-meldingen meer." },
  labels_saved: { tone: "done", text: "Labels opgeslagen." },
  rated: { tone: "done", text: "Je beoordeling is opgeslagen." },
  not_rated: { tone: "refused", text: "Je beoordeling is niet opgeslagen. Probeer het opnieuw." },
  briefing_saved: { tone: "done", text: "Briefing opgeslagen. De chef ziet dit op de dienst." },
  type_saved: { tone: "done", text: "Klanttype en tags opgeslagen." },
  chef_unblocked: { tone: "done", text: "Deze chef is niet meer geblokkeerd bij deze klant." },
  chef_unfavorited: { tone: "done", text: "Deze chef staat niet meer bij de favorieten van deze klant." },
} as const satisfies Record<string, Answer>;

export type PortalAnswerCode = keyof typeof PORTAL_ANSWERS;

/** Which answer belongs to a refused invitation. */
export const INVITE_REFUSED = {
  gone: "invite_failed",
  no_email: "no_email",
  login_taken: "login_taken",
} as const satisfies Record<string, PortalAnswerCode>;

/** Which answer belongs to an activation, also when only the welcome mail failed. */
export function activatedAnswer(
  result: { ok: true; emailSent: boolean; alreadyActive?: true } | { ok: false; withdrawn?: true },
): PortalAnswerCode {
  if (!result.ok) return result.withdrawn ? "access_withdrawn" : "activate_failed";
  if (result.alreadyActive) return "already_active";
  return result.emailSent ? "activated_sent" : "activated_no_email";
}

/** The state of a login in words. */
export const ACCOUNT_STATUS = {
  invited: "Uitgenodigd, nog niet actief",
  active: "Actief",
  disabled: "Toegang ingetrokken",
};
