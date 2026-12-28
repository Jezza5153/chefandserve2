import { redirect } from "next/navigation";

import { FormField, Input, Select } from "@/components/forms/Fields";
import { DetailShell } from "@/components/ui/DetailShell";
import { createClient, pageOf } from "@/lib/domain/new-people";
import { FOUND_US } from "@/lib/domain/origin-label";
import { cleanOrigin } from "@/lib/origin";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";
import { answerUrl, PORTAL_ANSWERS } from "@/lib/portal-answers";
import { typedFields } from "@/lib/typed-fields";

import { seenIn, whyNot } from "../../add-person";
import { AddPersonForm, type AddAnswer } from "../../AddPersonForm";

export const metadata = { title: "Nieuwe klant" };

const NEW_SHIFT_FOR = "/admin/business/shifts/new?clientId=";

export default async function NewClientPage({ searchParams }: { searchParams: Promise<{ terug?: string }> }) {
  await requirePermission("clients", "write");
  // One known word, so a link can never send somebody to another place.
  const forShift = (await searchParams).terug === "dienst";

  async function addClient(_previous: AddAnswer, form: FormData): Promise<AddAnswer> {
    "use server";
    const session = await requirePermission("clients", "write");
    const typed = typedFields(form);
    const fields = {
      companyName: typed.required("companyName", "Bedrijfsnaam"),
      contactName: typed.text("contactName") || null,
      email: typed.email("email", "E-mail"),
      phone: typed.text("phone") || null,
      address: typed.text("address") || null,
      city: typed.text("city") || null,
      origin: cleanOrigin({ how: typed.text("how") }),
    };
    const problem = typed.problem();
    if (problem) return { error: problem };

    const rights = await effectivePermissionKeys(session);
    const added = await createClient({ userId: session.user.id, rights, via: "office", seen: seenIn(form), fields });
    if (!added.ok) return whyNot(added);
    redirect(forShift ? `${NEW_SHIFT_FOR}${added.id}` : answerUrl(pageOf("client", added.id), PORTAL_ANSWERS, "added"));
  }

  return (
    <DetailShell
      className="mx-auto max-w-3xl"
      backHref={forShift ? "/admin/business/shifts/new" : "/admin/business/clients"}
      backLabel={forShift ? "Nieuwe shift" : "Alle klanten"}
      title="Nieuwe klant"
    >
      <p className="text-sm text-ink-700">
        Voor een klant die belt. Een aanvraag via de site voeg je toe vanuit de inbox. Een nieuwe klant staat eerst op
        &lsquo;Prospect&rsquo;.{forShift ? " Na het toevoegen ga je terug naar de shift, met deze klant gekozen." : null}
      </p>
      <AddPersonForm
        action={addClient}
        button="Klant toevoegen"
        again="Dit is een andere klant: toch toevoegen"
        pick={forShift ? { label: "Kies deze voor de shift", href: NEW_SHIFT_FOR } : undefined}
      >
        <FormField label="Bedrijfsnaam" htmlFor="companyName" required>
          <Input id="companyName" name="companyName" required autoComplete="off" />
        </FormField>
        <FormField label="Contactpersoon" htmlFor="contactName">
          <Input id="contactName" name="contactName" autoComplete="off" />
        </FormField>
        <FormField label="E-mail" htmlFor="email" hint="Zonder e-mailadres krijgt deze klant geen mail.">
          <Input id="email" name="email" type="email" autoComplete="off" />
        </FormField>
        <FormField label="Telefoon" htmlFor="phone">
          <Input id="phone" name="phone" type="tel" autoComplete="off" />
        </FormField>
        <FormField label="Adres" htmlFor="address">
          <Input id="address" name="address" autoComplete="off" />
        </FormField>
        <FormField label="Stad" htmlFor="city">
          <Input id="city" name="city" autoComplete="off" />
        </FormField>
        <FormField label="Hoe kwam deze klant bij ons?" htmlFor="how">
          <Select id="how" name="how" defaultValue="">
            <option value="">Weet ik niet</option>
            {Object.entries(FOUND_US).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </FormField>
      </AddPersonForm>
    </DetailShell>
  );
}
