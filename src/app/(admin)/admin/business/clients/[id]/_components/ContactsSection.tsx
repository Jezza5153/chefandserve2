import { AnswerForm, type AnswerAction } from "@/components/forms/AnswerForm";
import { btnClass, btnSecondaryClass, Checkbox, FormField, Input } from "@/components/forms/Fields";
import { DetailSection } from "@/components/ui/DetailShell";
import { clientContactRoleEnum, type ClientContact } from "@/lib/db/schema";
import { CONTACT_ROLES, getsMail, versionOf, type MailRoute } from "@/lib/domain/client-contacts";
import type { ClientContactRole } from "@/lib/domain/client-recipients";

const linkClass = "cursor-pointer font-ui text-[11px] uppercase tracking-wider text-burgundy hover:underline";

/**
 * The people at the client, one per role, and right under them where every mail really goes.
 * `routes` comes from the code that sends, so this list is never a second opinion.
 */
export function ContactsSection({
  contacts,
  routes,
  save,
  remove,
}: {
  contacts: ClientContact[];
  routes: MailRoute[];
  save: AnswerAction;
  remove: AnswerAction;
}) {
  const byRole = new Map(contacts.map((contact) => [contact.role, contact]));
  return (
    <DetailSection title="Contactpersonen">
      <p className="text-sm text-ink-600">
        Een contactpersoon krijgt de mail die bij hem hoort, in plaats van het hoofdadres of de factuur-e-mail. In
        facturen en in de mail over uren staan bedragen.
      </p>
      <ul className="mt-3 divide-y divide-ink-100">
        {clientContactRoleEnum.enumValues.map((role) => (
          <ContactLine key={role} role={role} contact={byRole.get(role)} save={save} remove={remove} />
        ))}
      </ul>

      <h3 className="mt-6 font-serif text-base text-ink-900">Wie krijgt welke mail</h3>
      <ul className="mt-2 space-y-1.5 text-sm">
        {routes.map((route) => (
          <li key={route.event} className={route.to.length === 0 ? "text-red-700" : "text-ink-700"}>
            {route.what}:{" "}
            <strong className="break-words font-medium">{route.to.length === 0 ? "niemand" : route.to.join(" en ")}</strong>{" "}
            ({route.why})
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-ink-500">
        Een uitnodiging of inloglink gaat altijd naar het adres van de login. Verandert de factuur-e-mail, dan krijgt het
        oude adres daar een bericht over.
      </p>
    </DetailSection>
  );
}

function ContactLine({
  role,
  contact,
  save,
  remove,
}: {
  role: ClientContactRole;
  contact: ClientContact | undefined;
  save: AnswerAction;
  remove: AnswerAction;
}) {
  const field = (name: string) => `contact-${role}-${name}`;
  const about = (
    <>
      <input type="hidden" name="role" value={role} />
      <input type="hidden" name="seen" value={versionOf(contact)} />
    </>
  );
  const aboutMail = !getsMail(role)
    ? "Krijgt vanzelf geen mail."
    : contact && !contact.receivesNotifications
      ? "De mail staat uit voor deze persoon."
      : null;
  // A new version closes the form again and fills it with what is saved.
  return (
    <li key={versionOf(contact)} className="py-3 text-sm">
      <p className="text-ink-900">
        <span className="font-medium">{CONTACT_ROLES[role].label}:</span>{" "}
        {contact ? (
          <span className="break-words">
            {[contact.name, contact.title, contact.email, contact.phone].filter(Boolean).join(" · ")}
          </span>
        ) : (
          <span className="text-ink-500">niemand</span>
        )}
      </p>
      {aboutMail ? <p className="text-xs text-ink-500">{aboutMail}</p> : null}
      <details className="mt-1">
        <summary className={linkClass}>{contact ? "Wijzigen" : "Toevoegen"}</summary>
        <AnswerForm action={save} className="mt-3 grid gap-3 md:grid-cols-2">
          {about}
          <FormField label="Naam" htmlFor={field("name")} required>
            <Input id={field("name")} name="name" defaultValue={contact?.name} required autoComplete="off" />
          </FormField>
          <FormField label="E-mail" htmlFor={field("email")} required>
            <Input id={field("email")} name="email" type="email" defaultValue={contact?.email} required autoComplete="off" />
          </FormField>
          <FormField label="Telefoon" htmlFor={field("phone")}>
            <Input id={field("phone")} name="phone" type="tel" defaultValue={contact?.phone ?? ""} autoComplete="off" />
          </FormField>
          <FormField label="Functie" htmlFor={field("title")}>
            <Input id={field("title")} name="title" defaultValue={contact?.title ?? ""} autoComplete="off" />
          </FormField>
          {getsMail(role) ? (
            <Checkbox name="mail" defaultChecked={contact?.receivesNotifications ?? true} label="Krijgt de mail" />
          ) : null}
          <div className="md:col-span-2">
            <button type="submit" className={btnClass}>
              Contactpersoon opslaan
            </button>
          </div>
        </AnswerForm>
      </details>
      {contact ? (
        <details className="mt-1">
          <summary className={linkClass}>Verwijderen</summary>
          <AnswerForm action={remove} className="mt-3 grid gap-3">
            {about}
            <p className="text-ink-700">
              {contact.name} verwijderen?
              {getsMail(role) ? " Daarna zie je hier naar wie deze mail dan gaat." : null}
            </p>
            <div>
              <button type="submit" className={btnSecondaryClass}>
                Ja, verwijder deze contactpersoon
              </button>
            </div>
          </AnswerForm>
        </details>
      ) : null}
    </li>
  );
}
