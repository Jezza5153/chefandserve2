/** Shared by the invoice tests: our own company details, filled in. Nothing here is a real company. */
import type { CompanyDetails } from "@/lib/company-details";
import { db } from "@/lib/db/client";
import { businessSettings } from "@/lib/db/schema";

export const COMPANY: CompanyDetails = {
  legalName: "Test Koks B.V.",
  street: "Proefstraat 1",
  postcode: "1234 AB",
  city: "Teststad",
  kvk: "12345678",
  btw: "NL123456789B01",
  iban: "NL13TEST0123456789",
  bic: "",
  accountName: "Test Koks",
};

/** Straight into the table, as the office left it. */
export async function fillCompany(details: Partial<CompanyDetails> = {}) {
  const value = { ...COMPANY, ...details };
  await db
    .insert(businessSettings)
    .values({ key: "company_details", value })
    .onConflictDoUpdate({ target: businessSettings.key, set: { value } });
}
