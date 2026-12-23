/**
 * What somebody can do with the card of an action: the words on its buttons, whether one click is
 * enough, and which text can still be changed. The screen gets these words, never the name of the
 * tool or its input.
 */
import type { ActionCard } from "@/lib/ai/runtime/action-card";

export type Draft = { text: string; subject?: string };

export type CardWords = {
  /** The button that carries it out. It says what happens. */
  yes: string;
  /** Not null: a second step, which names the amount or what it is about. */
  sure: { question: string; yes: string } | null;
  /** Cards with the same words here can be approved with one button. Null: only one by one. */
  together: string | null;
  /** The text that the person can still change. */
  draft: Draft | null;
};

/** They only send something. Of every other one the title of the card says what it does. */
const ONLY_SENDS: ReadonlySet<string> = new Set([
  "chefs.request_profile_data",
  "chefs.send_availability_reminder",
  "email.send",
  "email.send_to_chef",
  "email.send_to_client",
  "hours.send_reminder",
  "onboarding.request_missing",
]);
/** Where the title of the card is not something you do. */
const YES: Record<string, string> = {
  "placements.reply": "Plaats dit bericht",
  "shifts.create": "Maak deze dienst aan",
};
/** Internal, and to be undone on its own page. Whatever is not here is approved one by one. */
const TOGETHER: Record<string, string> = {
  "agenda.remember": "op de agenda zetten",
  "chefs.enrich_from_cv": "voorstellen uit een cv maken",
  "chefs.update_contact": "gegevens van een chef wijzigen",
  "contacts.log": "contact vastleggen",
  "intake.convert": "profielen maken",
  "memory.forget": "niet meer onthouden",
  "memory.remember": "onthouden",
  "reminders.complete": "afvinken",
  "reminders.create": "op je takenlijst zetten",
  "shifts.create": "nieuwe diensten",
  "shifts.update": "diensten wijzigen",
};
/** More receivers than somebody reads with one look. */
const MANY = 5;

const isAmount = ({ value }: { value: string }) => value.includes("€");
/** The copy that goes to the office itself does not count. */
const receivers = (card: ActionCard) => card.recipients.filter((to) => !to.startsWith("Kopie: ")).length;
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** The field of the input that holds the text of the card. None: the text came from the database. */
function textField(input: unknown, { text }: ActionCard): string | undefined {
  return text ? Object.entries(input ?? {}).find(([name, value]) => name !== "subject" && value === text)?.[0] : undefined;
}
const subjectOf = (input: unknown) => (input as { subject?: unknown } | null)?.subject;

export function wordsFor(tool: string, input: unknown, card: ActionCard): CardWords {
  const to = receivers(card);
  const yes = ONLY_SENDS.has(tool) && to > 0 ? `Verstuur naar ${to} ontvanger${to === 1 ? "" : "s"}` : (YES[tool] ?? card.title);
  const subject = subjectOf(input);
  return {
    yes,
    sure: secondStep(card, yes, to),
    together: card.recipients.length === 0 && !card.lines.some(isAmount) ? (TOGETHER[tool] ?? null) : null,
    draft: textField(input, card) ? { text: card.text!, ...(typeof subject === "string" && { subject }) } : null,
  };
}

function secondStep(card: ActionCard, yes: string, to: number): CardWords["sure"] {
  if (card.risk === "financial") {
    const amounts = card.lines.filter(isAmount);
    const about = amounts.length > 0 ? [...card.lines.slice(0, 1), ...amounts] : card.lines.slice(0, 3);
    const final = card.warning?.includes("niet terugdraaien") ? " Dit kun je niet terugdraaien." : "";
    return {
      question: `${[card.title, ...about.map(({ label, value }) => `${label}: ${value}`)].join(" · ")}.${final} Weet je het zeker?`,
      yes: `Ja, ${lowerFirst(yes)}`,
    };
  }
  if (to <= MANY) return null;
  return { question: `Dit gaat naar ${to} ontvangers en is daarna niet terug te halen. Weet je het zeker?`, yes: `Ja, ${lowerFirst(yes)}` };
}

/** The input with the text and subject as the person changed them. Null: this card has no text to change. */
export function withDraft(input: unknown, card: ActionCard, { text, subject }: Draft): object | null {
  const field = textField(input, card);
  if (!field) return null;
  return { ...(input as object), [field]: text, ...(typeof subjectOf(input) === "string" && subject !== undefined && { subject }) };
}
