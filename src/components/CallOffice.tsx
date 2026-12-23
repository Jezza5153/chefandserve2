import type { Locale } from "@/lib/i18n/locales";
import { officePhone, site } from "@/lib/site";

const WORDS: Record<Locale, { call: string; mail: string }> = {
  nl: { call: "Bel", mail: "Mail" },
  en: { call: "Call", mail: "Email" },
};

/**
 * The way to a person: a link that calls the office, or mails it when no number is known.
 * It can end a sentence: "Vragen? Bel +31 …". The room around it makes it 44 px high to tap,
 * without moving the text. It moves to the next line as a whole, and breaks only when a line is too short.
 */
export function CallOffice({ locale = "nl", phone = officePhone() }: { locale?: Locale; phone?: string | null }) {
  const { call, mail } = WORDS[locale];
  return (
    <a
      href={phone ? `tel:${phone}` : `mailto:${site.email}`}
      className="-my-3 inline-block max-w-full break-words py-3 font-medium text-burgundy underline underline-offset-4"
    >
      {phone ? `${call} ${phone === site.phone ? site.phoneDisplay : phone}` : `${mail} ${site.email}`}
    </a>
  );
}
