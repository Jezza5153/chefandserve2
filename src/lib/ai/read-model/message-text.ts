/**
 * A message of somebody else, as far as it may go to the supplier of the language model: without
 * mail addresses, phone numbers, IBAN, BSN and postcodes. Our own code keeps the mail address and
 * the phone number of the sender, to look up who it is.
 *
 * `redact` alone is not enough here. Days and hours are digits too: it takes "0900 1700 08-01" and
 * "08-01-2027 09:00" for phone numbers, while "06.12.34.56.78" and numbers from abroad stay. So days
 * and hours step aside first, and of what is left every row of seven digits or more goes.
 */
import { redact } from "@/lib/ai/rag/redact";
import { internationalNumber } from "@/lib/phone";

export type Sender = { email: string | null; phone: string | null };

/** Also "jan (at) hotel.nl", and with spaces around the sign. */
const ADDRESS =
  /[^\s<>()[\]",;:]+(?:@[^\s<>()[\]",;:]+| ?(?:@|[[(]at[\])]) ?[^\s<>()[\]",;:]+\.[a-z]{2,})/gi;
/** "1234 ab" as well, but not "1700 op" or "1000 in". */
const POSTCODE = new RegExp(
  "\\b[1-9]\\d{3}(?:| (?!(?:en|op|in|of|om|te|je|ze|we|is|zo|ma|di|wo|do|vr|za|er|nu|al|ik|na|ga|pm|am|at|to|or|on|if|as|an|no|so|kg|km)\\b))[a-z]{2}\\b",
  "gi",
);
const SENDER_LINE = /^[ *]*(?:van|from|afzender)[ *]*:.*$/im;

const DAY = "(?:0?[1-9]|[12]\\d|3[01])";
const MONTH = "(?:0?[1-9]|1[0-2])";
const HOUR = "(?:[01]?\\d|2[0-4])";

/** A day or an hour, whatever stands around it. Except "06-12-2034 56": that is a mobile number. */
const SURE = new RegExp(
  [
    `(?<![\\d:])${HOUR}:[0-5]\\d(?![\\d:])`,
    `(?<!\\d|\\d[-/.])(?!06.\\d\\d.\\d{4}[ .-]?\\d\\d *(?:$|[\\n,;]))${DAY}([-/.])${MONTH}\\1(?:20[2-4]\\d)(?!\\d)`,
    `(?<!\\d|\\d-)20[2-4]\\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])(?!\\d|-\\d)`,
  ].join("|"),
  "g",
);

/** Digits with what people put between them. */
const ROW = /[+(]{0,2}\d(?:[\d ()./_–—-]*\d)?/g;
/** What makes the last number of a row a day or an hour. */
const DAY_OR_HOUR_AFTER = /^ ?(?:uur\b|u\b|h\b|jan|feb|maa|mrt|mar|apr|mei|may|jun|jul|aug|sep|o[kc]t|nov|dec)/i;
const PART = [
  `${DAY}[-/]${MONTH}(?:[-/](?:20)?(?:2[4-9]|3\\d))?`, // 8-1, 08/01/27
  `${DAY}\\.${MONTH}\\.(?:20)?(?:2[4-9]|3\\d)`, // 08.01.27
  `${HOUR}\\.[0-5][05]`, // 9.30
  "(?:[01]\\d|2[0-4])(?:00|15|30|45)", // 0930
  `${HOUR} ?[-–—] ?${HOUR}`, // 9-17
  "20[2-4]\\d", // the year after "8 januari"
].join("|");
const DAYS_AND_HOURS = new RegExp(`^\\(?(?:[1-9]\\d? )?(?:${PART})(?:[ ()/–—-]+(?:${PART}))*$`);
/** "0900 1700", but not "0615 1230 45". */
const TWO_CLOCKS = /^\d{4}[ –—-]+\d{4}(?!\d|[ .-]?\d\d$)/;

function isDaysAndHours(row: string, after: string): boolean {
  const digits = row.replace(/\D/g, "").length;
  // Longer is not something people write, and takes the pattern very long.
  if (digits > 30 || row.length > 120) return false;
  const more = DAY_OR_HOUR_AFTER.test(after);
  // "10.00-18.00 2 koks"
  const last = more ? /[ –—-]+\d\d?$/ : /^ ?\p{L}/u.test(after) ? / (?:[1-9]|1\d|20)$/ : /$/;
  if (!DAYS_AND_HOURS.test(row.replace(last, ""))) return false;
  // "06-12-27 10-11" can be both. Then it is a phone number, and so is "05-15-09-12-38".
  const likeAPhone = /^(?:06|0\d{3}(?!\d))/.test(row) || (row.startsWith("0") && !/\d \d/.test(row));
  return more || digits !== 10 || !likeAPhone || TWO_CLOCKS.test(row);
}

const only = (found: Set<string>) => (found.size === 1 ? [...found][0] : null);

/**
 * The text without what identifies the sender, and that sender. Two addresses and no line "Van:",
 * or two phone numbers: then we do not know whose they are, and there is none.
 */
export function withoutContacts(message: string): { text: string; sender: Sender } {
  const kept: string[] = [];
  /** One sign that no pattern looks at, until everything else is gone. */
  const aside = (part: string) => String.fromCharCode(0xe000 + kept.push(part) - 1);
  const mails = new Set<string>();
  const phones = new Set<string>();
  const mailsIn = (text: string) =>
    (text.match(ADDRESS) ?? []).map((m) => m.toLowerCase().replace(/ ?[[(]at[\])] ?/, "@").replace(/ |^mailto:|[.!?'*]+$/g, ""));

  const plain = message
    // It would turn "1½" into eleven halves.
    .replace(/(?<=\d)½/g, ",5")
    .normalize("NFKC")
    .replace(/[\u00ad\u200b-\u200f\u2060\ufeff\ue000-\uf8ff]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\t·•]/g, " ")
    .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15))
    // "06:12 34 56 78" is no hour.
    .replace(/\b06:(?=\d\d(?:[ .-]?\d\d){3}(?!\d))/g, "06 ");
  for (const mail of mailsIn(plain)) mails.add(mail);
  const from = mailsIn(SENDER_LINE.exec(plain)?.[0] ?? "")[0];

  const rows = plain
    .replace(ADDRESS, "<email>")
    .replace(POSTCODE, "<postcode>")
    .replace(SURE, aside)
    .replace(ROW, (row: string, at: number, all: string) => {
      const after = all.slice(at + row.length, at + row.length + 12);
      const digits = row.replace(/\D/g, "").length;
      // The digits of a postcode, and the first two of an IBAN, are for `redact`.
      if (digits < 7) return /^ ?[A-Z]{2}\b/.test(after) || /[A-Z]{2}$/.test(all.slice(0, at)) ? row : aside(row);
      if (isDaysAndHours(row, after)) return aside(row);
      const inIban = /(?:[A-Z]{2}\d{2} ?[A-Z]{4}|nl ?\d{2} ?[a-z]{4}) ?$/i.test(all.slice(Math.max(0, at - 11), at));
      if (inIban || !/^[+(]*[0+]/.test(row)) return row;
      const phone = internationalNumber(row);
      // Without nine digits behind +31 it was something else, or something else stood next to it.
      if (phone && !/^\+31(?!\d{9}$)/.test(phone)) phones.add(phone);
      return "<phone>";
    });

  const text = redact(rows)
    .text.replace(ROW, (row) => (row.replace(/\D/g, "").length < 7 ? row : "<number>"))
    .replace(/[\ue000-\uf8ff]/g, (sign) => kept[sign.charCodeAt(0) - 0xe000]);
  return { text, sender: { email: from ?? only(mails), phone: only(phones) } };
}
