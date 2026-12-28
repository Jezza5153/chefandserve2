/** A number as people type it ("06-…", "0031 6…", "+31 (0)6…") as "+316…", or null when it is none. */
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

/** The link that opens a WhatsApp chat. It wants the country code without a plus. */
export function whatsAppLink(phone: string | null | undefined): string | null {
  const number = phone ? internationalNumber(phone) : null;
  return number && `https://wa.me/${number.slice(1)}`;
}
