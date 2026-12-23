import { redirect } from "next/navigation";

import { Checkbox, FormField, Input, MoneyInput, Select } from "@/components/forms/Fields";
import { DetailShell } from "@/components/ui/DetailShell";
import { segmentEnum, vakniveauEnum } from "@/lib/db/schema";
import { createChef, pageOf } from "@/lib/domain/new-people";
import { FOUND_US } from "@/lib/domain/origin-label";
import { formatChefRole, formatSegment } from "@/lib/labels";
import { cleanOrigin } from "@/lib/origin";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";
import { answerUrl, PORTAL_ANSWERS } from "@/lib/portal-answers";
import { typedFields } from "@/lib/typed-fields";

import { seenIn, whyNot } from "../../add-person";
import { AddPersonForm, type AddAnswer } from "../../AddPersonForm";

export const metadata = { title: "Nieuwe chef" };

export default async function NewChefPage() {
  await requirePermission("chefs", "write");

  async function addChef(_previous: AddAnswer, form: FormData): Promise<AddAnswer> {
    "use server";
    const session = await requirePermission("chefs", "write");
    const typed = typedFields(form);
    const segments = segmentEnum.enumValues.filter((s) => form.getAll("segments").includes(s));
    const fields = {
      fullName: typed.required("fullName", "Naam"),
      email: typed.email("email", "E-mail"),
      phone: typed.text("phone") || null,
      city: typed.text("city") || null,
      vakniveau: typed.choice("vakniveau", "Vakniveau", vakniveauEnum.enumValues),
      segments: segments.length > 0 ? segments : null,
      hourlyRateMinCents: typed.rate("hourlyRateMinEur", "Tarief van"),
      hourlyRateMaxCents: typed.rate("hourlyRateMaxEur", "Tarief tot"),
      origin: cleanOrigin({ how: typed.text("how") }),
    };
    const problem = typed.problem();
    if (problem) return { error: problem };

    const rights = await effectivePermissionKeys(session);
    const added = await createChef({ userId: session.user.id, rights, via: "office", seen: seenIn(form), fields });
    if (!added.ok) return whyNot(added);
    redirect(answerUrl(pageOf("chef", added.id), PORTAL_ANSWERS, "added"));
  }

  return (
    <DetailShell className="mx-auto max-w-3xl" backHref="/admin/business/chefs" backLabel="Alle chefs" title="Nieuwe chef">
      <p className="text-sm text-ink-700">
        Voor een chef die belt of binnenloopt. Een aanmelding via de site voeg je toe vanuit de inbox. Een nieuwe chef
        staat eerst op &lsquo;Onboarding&rsquo;.
      </p>
      <AddPersonForm action={addChef} button="Chef toevoegen" again="Dit is iemand anders: toch als nieuwe chef toevoegen">
        <FormField label="Naam" htmlFor="fullName" required>
          <Input id="fullName" name="fullName" required autoComplete="off" />
        </FormField>
        <FormField label="Stad" htmlFor="city">
          <Input id="city" name="city" autoComplete="off" />
        </FormField>
        <FormField label="E-mail" htmlFor="email" hint="Vul een e-mailadres of een telefoonnummer in, liefst allebei.">
          <Input id="email" name="email" type="email" autoComplete="off" />
        </FormField>
        <FormField label="Telefoon" htmlFor="phone">
          <Input id="phone" name="phone" type="tel" autoComplete="off" />
        </FormField>
        <FormField label="Vakniveau" htmlFor="vakniveau">
          <Select id="vakniveau" name="vakniveau" defaultValue="">
            <option value="">Nog niet bekend</option>
            {vakniveauEnum.enumValues.map((level) => (
              <option key={level} value={level}>
                {formatChefRole(level)}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Hoe kwam deze chef bij ons?" htmlFor="how">
          <Select id="how" name="how" defaultValue="">
            <option value="">Weet ik niet</option>
            {Object.entries(FOUND_US).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Tarief van (€/uur)" htmlFor="hourlyRateMinEur">
          <MoneyInput id="hourlyRateMinEur" name="hourlyRateMinEur" placeholder="25,00" />
        </FormField>
        <FormField label="Tarief tot (€/uur)" htmlFor="hourlyRateMaxEur">
          <MoneyInput id="hourlyRateMaxEur" name="hourlyRateMaxEur" placeholder="32,50" />
        </FormField>
        <fieldset className="col-span-full">
          <legend className="mb-1 font-ui text-[11px] font-medium text-ink-700">Waar werkt deze chef?</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {segmentEnum.enumValues.map((segment) => (
              <Checkbox key={segment} name="segments" value={segment} label={formatSegment(segment)} />
            ))}
          </div>
        </fieldset>
      </AddPersonForm>
    </DetailShell>
  );
}
