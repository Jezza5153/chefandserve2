import Link from "next/link";

import { DetailSection, DetailShell } from "@/components/ui/DetailShell";
import { allContacts, CONTACT_ROLES, getsMail, type ContactInList } from "@/lib/domain/client-contacts";
import { formatDutchDay } from "@/lib/dutch-time";
import { requirePermission } from "@/lib/permissions";

export const metadata = { title: "Contactpersonen" };
export const dynamic = "force-dynamic";

/** Which mails go to this contact, or why none does. */
function mailLine(contact: ContactInList): string {
  if (!getsMail(contact.role)) return "Krijgt vanzelf geen mail.";
  if (contact.badAddress) return "Dit is geen goed e-mailadres, dus deze persoon krijgt geen mail.";
  if (!contact.mailOn) return "De mail staat uit voor deze persoon.";
  if (contact.gets.length === 0) return "De klant heeft deze mail zelf uitgezet.";
  return `Krijgt: ${contact.gets.join(" · ")}`;
}

export default async function ContactsPage() {
  await requirePermission("clients", "write");
  const contacts = await allContacts();
  const byClient = new Map<string, ContactInList[]>();
  for (const contact of contacts) byClient.set(contact.clientId, [...(byClient.get(contact.clientId) ?? []), contact]);
  const elsewhere = contacts.filter((contact) => contact.takesInvoicesFrom);

  return (
    <DetailShell backHref="/admin/business/clients" backLabel="Klanten" title="Contactpersonen">
      <p className="max-w-3xl text-sm text-ink-700">
        Alle contactpersonen van alle klanten, en welke mail zij krijgen. In facturen en in de mail over uren staan
        bedragen: loop de lijst na voordat er een factuur uitgaat. Een klant zonder contactpersoon staat hier niet. Die
        mail gaat naar de adressen op de klantpagina.
      </p>

      {elsewhere.length > 0 ? (
        <DetailSection title={`Facturen naar een ander adres dan op de klantpagina (${elsewhere.length})`} className="border-amber-300 bg-amber-50">
          <ul className="space-y-1 text-sm text-amber-900">
            {elsewhere.map((contact) => (
              <li key={contact.clientId} className="break-words">
                <a href={`#klant-${contact.clientId}`} className="font-medium underline">
                  {contact.client}
                </a>
                : naar {contact.email}. Op de klantpagina staat {contact.takesInvoicesFrom}
              </li>
            ))}
          </ul>
        </DetailSection>
      ) : null}

      {contacts.length === 0 ? (
        <p className="mt-6 text-sm text-ink-500">Er is nog geen contactpersoon. Toevoegen doe je op de pagina van een klant.</p>
      ) : null}
      {[...byClient].map(([clientId, theirs]) => (
        <section key={clientId} id={`klant-${clientId}`} className="mt-6 scroll-mt-6 rounded-lg border border-ink-200 bg-white p-5">
          <h2 className="font-serif text-lg text-ink-900">
            <Link href={`/admin/business/clients/${clientId}`} className="hover:text-burgundy hover:underline">
              {theirs[0]!.client}
            </Link>
          </h2>
          <ul className="mt-2 divide-y divide-ink-100 text-sm">
            {theirs.map((contact) => (
              <li key={contact.role} className="py-2.5">
                <p className="break-words text-ink-900">
                  <span className="font-medium">{CONTACT_ROLES[contact.role].label}:</span>{" "}
                  {[contact.name, contact.title, contact.email].filter(Boolean).join(" · ")}
                </p>
                <p className="text-ink-600">{mailLine(contact)}</p>
                <p className="text-xs text-ink-500">
                  Laatst gewijzigd op {formatDutchDay(contact.changedAt, { day: "numeric", month: "long", year: "numeric" })}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </DetailShell>
  );
}
