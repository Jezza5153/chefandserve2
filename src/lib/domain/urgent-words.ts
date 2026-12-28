/**
 * Does a message say that somebody will not be there, or that something cannot wait?
 *
 * Only whole words, and only in what the sender wrote now: a reply carries the older mail along.
 * When in doubt it says yes. A mail too many with "Spoed" costs a look, one too few costs a shift.
 */

/** Up to `n` words of the same sentence. */
const words = (n: number) => `(?:[^\\s.!?]+\\s+){0,${n}}?`;
const day =
  "(?:vandaag|vanavond|vanmiddag|vanmorgen|vannacht|morgen|morgenavond|overmorgen|" +
  "maandag|dinsdag|woensdag|donderdag|vrijdag|zaterdag|zondag)";

const URGENT = [
  // cannot wait
  "(?<!geen |niet )spoed(?:geval|aanvraag|klus)?",
  "(?<!niet |not )(?:urgent|dringend)",
  "vandaag|zo snel mogelijk|asap|direct|nu meteen|noodgeval|emergency",
  // ill
  "(?<!niet |niet meer |niet langer |nooit )ziek|zieke|ziekgemeld|ziekmelden|ziekmelding|koorts|(?:buik)?griep",
  "voel(?:t|en)? (?:me|mij|zich|ons) (?:echt |helaas |erg )?niet (?:zo )?(?:lekker|goed)",
  "(?:lig|ligt|opgenomen) in het ziekenhuis",
  "sick|fever|the flu|(?:am|i'm|is|are|feel|feeling|feels|fell|too|very) ill",
  "(?:not feeling|(?:don'?t|do not) feel) (?:so |very |too )?(?:well|good)",
  // not coming
  "verhinderd|verhindering|afzeggen|niet (?:komen )?opdagen|niet op komen dagen|niet opgedaagd|niet verschenen",
  `(?:me|mij) ${words(2)}(?:afmelden|af te melden) voor ${words(2)}${day}|meld (?:me|mij) ${words(2)}af voor ${words(2)}${day}`,
  `(?:kan|kunnen|kon|ga|gaan|zal) ${words(6)}niet (?:meer |op tijd |naar \\S+ ){0,2}(?:komen|werken|aanwezig zijn|bij zijn)`,
  `(?:kan|kunnen) er ${words(2)}niet (?:bij )?zijn|ben er ${words(1)}${day} ${words(1)}niet`,
  `(?:kan|kunnen) ${words(2)}${day} ${words(2)}niet(?=\\s*(?:[.,!?;]|\\n|$|want |omdat |door ))`,
  `(?:kan|kunnen) (?:helaas |toch ){0,2}niet (?:op )?${day}`,
  `(?:lukt|gaat) ${words(2)}${day} ${words(1)}niet|${day} (?:lukt|gaat) ${words(2)}niet`,
  "(?:chef|kok) is er (?:nog |nog steeds )?niet|(?:chef|kok) is (?:nog )?niet (?:gekomen|er)",
  `red(?:den)? het ${words(2)}niet|(?:ga|gaan|kan|kunnen) het ${words(2)}niet redden`,
  "(?:can'?t|cannot|can not|not able to|unable to|not going to) (?:come|make it|work|be there)",
  "(?:won'?t|will not) (?:come|make it|be there|be coming|be able to (?:come|make it|work|be there))",
  "i (?:won'?t|will not) work",
  "not coming|not showing up|(?:didn't|did not|hasn't|has not) (?:show(?:n|ed)? up|arrived?)",
  "(?:never|nobody|no one) (?:has )?(?:shown|showed) up|no[ -]?show",
  // late, or something happened
  "(?<!niet )te laat(?! om )|(?:minuten|min|kwartier|half uur|uur) later",
  "(?:too|running|be|am|i'm|is|are) (?:a (?:bit|little) )?late|(?:minutes|mins?|hours?) late",
  "(?<!per )(?:ongeluk|ongeval)|gewond|injured|(?<!by )accident",
];
const URGENT_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${URGENT.join("|")})(?![\\p{L}\\p{N}])`, "iu");

/** The line a mail program puts above the older mail. */
const OLDER_MAIL = [
  /^\s*(?:on|op)\b[^\n]*(?:\n[^\n]+)?\b(?:wrote|schreef|geschreven)\b[^\n]*(?:\n[^\n]+)?:[ \t]*$/im,
  /^[\s*]*(?:from|van):[^\n]*\n(?:[^\n]*\n)?[\s*]*(?:sent|date|verzonden|datum):/im,
  /^\s*-{2,}\s*(?:original message|oorspronkelijk bericht|forwarded message|doorgestuurd bericht)/im,
];

/** What the sender wrote now, without the older mail below or around it. */
export function newestPart(body: string): string {
  const text = body.replace(/\r\n?/g, "\n");
  // Marked with ">": the answer can stand above, below or in between.
  const own = text.replace(/^[ \t]*>.*\n?/gm, "");
  const starts = OLDER_MAIL.map((line) => line.exec(own)).filter((m) => m !== null);
  let newest = own;
  if (starts.length > 0) {
    const first = starts.reduce((a, b) => (b.index < a.index ? b : a));
    newest = own.slice(0, first.index) + (own === text ? "" : own.slice(first.index + first[0].length));
  }
  // Nothing of their own, so they passed the older mail on: then that is the message.
  return newest.trim() ? newest : text;
}

export function isUrgent(subject: string, body: string): boolean {
  const newest = newestPart(body);
  // "Re: ziekmelding" is still the subject when everything has long been solved.
  const isReply = /^\s*(?:re|antw|aw)\s*:/i.test(subject) && newest.trim() !== "";
  // Phones write ’ and web pages a space that does not break.
  const text = `${isReply ? "" : subject}\n${newest}`.replace(/[’‘`´]/g, "'").replace(/[^\S\n]+/g, " ");
  // A line can end in the middle of a sentence, or be the end of one.
  return URGENT_RE.test(text) || URGENT_RE.test(text.replace(/\n/g, " "));
}
