/**
 * What somebody can do with the card of an action: the words on its buttons, whether one click is
 * enough, and which text can still be changed. The screen gets these words, never the name of the
 * tool or its input.
 */
import type { ActionCard, CardItem } from "@/lib/ai/runtime/action-card";
import { formatEuro } from "@/lib/hours-labels";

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
  /** Can it be put back afterwards, and if not, what then. */
  after: string;
  /** It goes to somebody else, so the screen waits a moment before it sends the yes. Money has its second step. */
  later: boolean;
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
  "shifts.add": "Maak aan",
  "shifts.create": "Maak deze dienst aan",
};
/** Internal, and to be undone on its own page. Whatever is not here is approved one by one. */
const TOGETHER: Record<string, string> = {
  "agenda.remember": "op de agenda zetten",
  "agenda.update": "agendapunten bijwerken",
  "chefs.enrich_from_cv": "voorstellen uit een cv maken",
  "chefs.update_contact": "gegevens van een chef wijzigen",
  "chefs.update": "gegevens van een chef wijzigen",
  "clients.update": "gegevens van een klant wijzigen",
  "contacts.log": "contact vastleggen",
  "intake.convert": "profielen maken",
  "memory.forget": "niet meer onthouden",
  "memory.remember": "onthouden",
  "reminders.complete": "afvinken",
  "reminders.create": "op je takenlijst zetten",
  "shifts.add": "nieuwe diensten",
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
    // A list is looked at line by line, so never together with another card.
    together: card.recipients.length === 0 && !card.items && !card.lines.some(isAmount) ? (TOGETHER[tool] ?? null) : null,
    draft: textField(input, card) ? { text: card.text!, ...(typeof subject === "string" && { subject }) } : null,
    after: afterwards(card),
    later: card.risk !== "financial" && to > 0,
  };
}

/** What is still ticked on a card with several lines. */
export type Ticked = Pick<CardWords, "yes" | "sure"> & {
  /** Only who hears something about a line that goes on. */
  recipients: string[];
  /** Of the lines that go on, by their place on the card. */
  goes: number[];
  /** What they are worth together, when the lines have amounts. */
  total: string | null;
};

/**
 * The buttons and receivers for what the person left ticked, on the screen and on the server alike.
 * `leaveOut`: places on the card. A line that cannot be done never goes on.
 */
export function whenTicked({ card, yes, sure }: Pick<CardWords, "yes" | "sure"> & { card: ActionCard }, leaveOut: readonly number[]): Ticked {
  const { items, recipients } = card;
  if (!items) return { yes, sure, recipients, goes: [], total: null };
  const on = (item: CardItem, i: number) => !item.leftOut && !leaveOut.includes(i);
  const going = items.filter(on);
  const hears = new Set(going.flatMap((item) => item.recipients ?? []));
  const silent = new Set(items.flatMap((item) => item.recipients ?? []).filter((to) => !hears.has(to)));
  const left = { ...card, recipients: recipients.filter((to) => !silent.has(to)) };
  const cents = going.flatMap(({ amountCents }) => amountCents ?? []);
  const total = cents.length > 0 ? formatEuro(cents.reduce((sum, n) => sum + n, 0)) : null;
  const button = `${yes} (${going.length})`;
  const lines = [
    { label: "Aantal", value: `${going.length} van ${items.length}` },
    ...(total ? [{ label: "Samen", value: total }] : []),
  ];
  return {
    yes: button,
    sure: secondStep({ ...left, lines: card.risk === "financial" ? lines : [] }, button, receivers(left)),
    recipients: left.recipients,
    goes: items.flatMap((item, i) => (on(item, i) ? [i] : [])),
    total,
  };
}

function secondStep(card: ActionCard, yes: string, to: number): CardWords["sure"] {
  if (card.risk === "financial") {
    const amounts = card.lines.filter(isAmount);
    const about = amounts.length > 0 ? [...card.lines.slice(0, 1), ...amounts] : card.lines.slice(0, 3);
    const final = card.undo.can ? "" : ` ${FINAL}`;
    return {
      question: `${[card.title, ...about.map(({ label, value }) => `${label}: ${value}`)].join(" · ")}.${final} Weet je het zeker?`,
      yes: `Ja, ${lowerFirst(yes)}`,
    };
  }
  if (to <= MANY) return null;
  return { question: `Dit gaat naar ${to} ontvangers en is daarna niet terug te halen. Weet je het zeker?`, yes: `Ja, ${lowerFirst(yes)}` };
}

const FINAL = "Dit kan niet ongedaan worden gemaakt.";

function afterwards({ undo }: ActionCard): string {
  if (undo.can) return "Je kunt dit 30 dagen ongedaan maken.";
  return undo.instead ? `${FINAL} Klopt het later toch niet: ${undo.instead}.` : FINAL;
}

/** The input with the text and subject as the person changed them. Null: this card has no text to change. */
export function withDraft(input: unknown, card: ActionCard, { text, subject }: Draft): object | null {
  const field = textField(input, card);
  if (!field) return null;
  return { ...(input as object), [field]: text, ...(typeof subjectOf(input) === "string" && subject !== undefined && { subject }) };
}
