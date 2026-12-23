/** The Dutch words for a privacy request, in the office, in mails and for the assistant. */
export const PRIVACY_TYPE_LABELS: Record<string, string> = {
  access: "inzage",
  export: "export",
  correction: "correctie",
  deletion: "verwijdering",
  other: "overig",
};

/** The fields the office can correct on request (`correctableFields`). */
export const CORRECTION_FIELD_LABELS: Record<string, string> = {
  fullName: "naam",
  email: "e-mailadres",
  phone: "telefoonnummer",
  city: "woonplaats",
  specialties: "specialiteiten",
  companyName: "bedrijfsnaam",
  contactName: "contactpersoon",
  billingEmail: "e-mailadres voor facturen",
  kvk: "KvK-nummer",
  btw: "btw-nummer",
};
