/**
 * /admin/business/bedrijfsgegevens: our own name, address, numbers and bank account, as they go on
 * an invoice. Every field may stay empty. An invoice then says what is missing.
 */
import { redirect } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass, FormField, Input } from "@/components/forms/Fields";
import { COMPANY_FIELDS, getCompanyDetails, missingCompanyDetails, saveCompanyDetails } from "@/lib/company-details";
import { isImpersonating } from "@/lib/domain/impersonation";
import { requirePermission } from "@/lib/permissions";
import { shownAnswer, type Answer } from "@/lib/portal-answers";
import { site } from "@/lib/site";

import { AnswerNote } from "../AnswerNote";

export const metadata = { title: "Bedrijfsgegevens", robots: { index: false } };
export const dynamic = "force-dynamic";

const PAGE = "/admin/business/bedrijfsgegevens";
const ANSWERS = {
  saved: { tone: "done", text: "Opgeslagen. Dit komt op de volgende factuur die je verstuurt. Facturen die al vaststaan blijven zoals ze zijn." },
} as const satisfies Record<string, Answer>;

/** The public site says these things too. Whether they are right for an invoice, a person decides. */
const onSite = (value: string) => `Op de website staat nu: ${value}.`;
const HINTS: Partial<Record<keyof typeof COMPANY_FIELDS, string>> = {
  legalName: `Zoals het in het Handelsregister staat. ${onSite(site.legalName)}`,
  street: onSite(site.address.street),
  postcode: onSite(site.address.postalCode),
  city: onSite(site.address.locality),
  kvk: `Acht cijfers. ${onSite(site.kvk)}`,
  btw: "Bijvoorbeeld NL123456789B01.",
  iban: "Klanten betalen hun facturen op deze rekening.",
  bic: "Alleen als je bank erom vraagt.",
  accountName: "De naam die de bank bij deze rekening heeft.",
};

export default async function CompanyDetailsPage({ searchParams }: { searchParams: Promise<{ ok?: string }> }) {
  await requirePermission("settings", "write");
  const details = await getCompanyDetails();
  const missing = missingCompanyDetails(details);

  async function save(_previous: string | null, formData: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("settings", "write");
    if (await isImpersonating()) return "Er is niets opgeslagen: dit kan niet terwijl je met iemand meekijkt. Stop daar eerst mee.";
    const res = await saveCompanyDetails({ form: formData, opened: details, actorUserId: session.user.id });
    if (!res.ok) return res.error;
    redirect(`${PAGE}?ok=saved`);
  }

  const field = (name: keyof typeof COMPANY_FIELDS) => (
    <FormField label={COMPANY_FIELDS[name]} htmlFor={name} hint={HINTS[name]}>
      <Input id={name} name={name} defaultValue={details[name]} autoComplete="off" />
    </FormField>
  );

  return (
    <div className="mx-auto max-w-3xl">
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">Instellingen</p>
      <h1 className="mt-3 font-serif text-4xl text-ink-900">Bedrijfsgegevens</h1>
      <p className="mt-4 max-w-prose text-sm leading-relaxed text-ink-700">
        Dit staat als afzender op elke factuur. Weet je iets nog niet? Laat het leeg en vul het later in.
      </p>
      <AnswerNote answer={shownAnswer(ANSWERS, await searchParams)} />

      {missing.length > 0 ? (
        <p className="mt-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span className="font-medium">Er kan nog geen factuur weg. </span>
          Nog in te vullen: {missing.join(", ")}.
        </p>
      ) : null}

      <AnswerForm action={save} className="mt-6 grid gap-5 rounded-lg border border-ink-200 bg-white p-6 sm:grid-cols-2">
        <div className="sm:col-span-2">{field("legalName")}</div>
        <div className="sm:col-span-2">{field("street")}</div>
        {field("postcode")}
        {field("city")}
        {field("kvk")}
        {field("btw")}
        <div className="sm:col-span-2">{field("accountName")}</div>
        {field("iban")}
        <FormField label="IBAN nog een keer" htmlFor="ibanAgain" hint="Alleen nodig als je het rekeningnummer wijzigt. Alle eigenaren krijgen daar een melding van.">
          <Input id="ibanAgain" name="ibanAgain" autoComplete="off" />
        </FormField>
        {field("bic")}
        <div className="sm:col-span-2">
          <button type="submit" className={btnClass}>Opslaan</button>
        </div>
      </AnswerForm>
    </div>
  );
}
