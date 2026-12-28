import type { Contact } from "@/lib/domain/shift-defaults";
import type { typedFields } from "@/lib/typed-fields";

/**
 * Who the chef asks for, from `ShiftFields`. Call it before `readShiftForm`, which gathers what is wrong.
 * `shown` is what stood in the form: nobody typed that, so it is never too long.
 */
export function readTypedContact(typed: ReturnType<typeof typedFields>, shown: Contact): Contact {
  const line = (field: string, label: string, max: number, stood: string | null) => {
    const text = typed.text(field).replace(/\s+/g, " ");
    if (text.length > max && text !== stood) typed.refuse(label, `dit is te lang. Het mag hooguit ${max} tekens zijn.`);
    return text || null;
  };
  return {
    name: line("onsiteContactName", "Melden bij", 200, shown.name),
    phone: line("onsiteContactPhone", "Telefoon op de werkplek", 40, shown.phone),
  };
}

export const sameContact = (a: Contact, b: Contact) => a.name === b.name && a.phone === b.phone;
