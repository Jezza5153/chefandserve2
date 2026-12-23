/**
 * What the office changes on a chef: the form on the chef page (`updateChefBasics`), and one
 * correction at a time (`updateChefContact`).
 *
 * Owner-side chef contact corrections (AI reality-audit gap #6) — "de telefoon van Daniel is
 * verkeerd, zet 'm op 06-…". Scoped to the SAFE, owner-correctable basics (phone, name, city);
 * AVG-sensitive fields (BSN/IBAN/ID) and vakniveau/rate are deliberately NOT here. One verb,
 * one function: the AI tool chefs.update_contact wraps this. Atomic + audited.
 */
import { and, eq, isNull } from "drizzle-orm";

import { recordAuditFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { chefs, chefStatusEnum, segmentEnum, vakniveauEnum } from "@/lib/db/schema";
import { sharedEmailProblem } from "@/lib/domain/shared-email";
import { sanitizeSkillTags } from "@/lib/domain/skill-tags";
import { changedFields, typedFields } from "@/lib/typed-fields";

export type UpdateChefContactArgs = {
  chefId: string;
  editorUserId: string;
  phone?: string;
  fullName?: string;
  city?: string;
};
export type UpdateChefContactResult =
  | { ok: true; chefId: string; changed: string[] }
  | { ok: false; error: string };

export async function updateChefContact(args: UpdateChefContactArgs): Promise<UpdateChefContactResult> {
  const [chef] = await db
    .select({ phone: chefs.phone, fullName: chefs.fullName, city: chefs.city })
    .from(chefs)
    .where(and(eq(chefs.id, args.chefId), isNull(chefs.deletedAt)))
    .limit(1);
  if (!chef) return { ok: false, error: "Deze chef bestaat niet (meer)." };

  const set: Record<string, unknown> = {};
  const changed: string[] = [];
  if (args.phone !== undefined) {
    const v = args.phone.trim() || null;
    if (v !== chef.phone) {
      set.phone = v;
      changed.push("telefoon");
    }
  }
  if (args.fullName !== undefined) {
    const v = args.fullName.trim();
    if (v && v !== chef.fullName) {
      set.fullName = v;
      changed.push("naam");
    }
  }
  if (args.city !== undefined) {
    const v = args.city.trim() || null;
    if (v !== chef.city) {
      set.city = v;
      changed.push("stad");
    }
  }
  if (changed.length === 0) return { ok: true, chefId: args.chefId, changed };

  await db.update(chefs).set({ ...set, updatedAt: new Date() }).where(eq(chefs.id, args.chefId));
  await recordAuditFromRequest({
    userId: args.editorUserId,
    action: "chefs.contact_updated",
    resource: "chefs",
    resourceId: args.chefId,
    after: { changed },
  });
  return { ok: true, chefId: args.chefId, changed };
}

/** What the form "Bewerken" opens with. Nothing else of the chef: it travels to the browser and back with the button. */
export const chefBasics = (chef: typeof chefs.$inferSelect) => ({
  fullName: chef.fullName,
  status: chef.status,
  email: chef.email,
  phone: chef.phone,
  city: chef.city,
  yearsExperience: chef.yearsExperience,
  vakniveau: chef.vakniveau,
  segments: chef.segments,
  skillTags: chef.skillTags,
  specialties: chef.specialties,
  languages: chef.languages,
  street: chef.street,
  houseNumber: chef.houseNumber,
  postcode: chef.postcode,
  travelRadiusKm: chef.travelRadiusKm,
  hourlyRateMinCents: chef.hourlyRateMinCents,
  hourlyRateMaxCents: chef.hourlyRateMaxCents,
  notes: chef.notes,
});
export type ChefBasics = ReturnType<typeof chefBasics>;

/** The Dutch "1011 AB", so the search for a place on the map gets one shape. Anything else stays as typed. */
function tidyPostcode(typed: string): string | null {
  const dutch = typed.toUpperCase().replace(/\s+/g, "").match(/^(\d{4})([A-Z]{2})$/);
  return dutch ? `${dutch[1]} ${dutch[2]}` : typed.toUpperCase() || null;
}

/**
 * Saves the form "Bewerken" of the chef page. Every field is checked first: one mistake and nothing is saved.
 * Only what differs from `opened` is written, so what a colleague saved in the meantime stays.
 */
export async function updateChefBasics(args: {
  chefId: string;
  form: FormData;
  opened: ChefBasics;
  editorUserId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { chefId, form, opened, editorUserId } = args;
  const typed = typedFields(form);
  const optional = (field: string) => typed.text(field) || null;
  const some = (values: string[]) => (values.length > 0 ? values : null);

  const hourlyRateMinCents = typed.rate("hourlyRateMinEur", "Tarief van");
  const hourlyRateMaxCents = typed.rate("hourlyRateMaxEur", "Tarief tot");
  if (hourlyRateMinCents !== null && hourlyRateMaxCents !== null && hourlyRateMinCents > hourlyRateMaxCents) {
    typed.refuse("Tarief van", "dit is hoger dan 'Tarief tot'.");
  }
  const set = {
    fullName: typed.required("fullName", "Volledige naam"),
    status: typed.choice("status", "Status", chefStatusEnum.enumValues) ?? undefined,
    email: typed.email("email", "E-mail"),
    phone: optional("phone"),
    city: optional("city"),
    yearsExperience: typed.whole("yearsExperience", "Jaren ervaring", 0, 70),
    vakniveau: typed.choice("vakniveau", "Vakniveau", vakniveauEnum.enumValues),
    segments: some(segmentEnum.enumValues.filter((s) => form.getAll("segments").includes(s))),
    // Only tags of the fixed list: matching and the assistant search on those.
    skillTags: some(sanitizeSkillTags(form.getAll("skillTags").map(String))),
    specialties: optional("specialties"),
    languages: some(typed.text("languages").split(",").map((l) => l.trim()).filter(Boolean)),
    street: optional("street"),
    houseNumber: optional("houseNumber"),
    postcode: tidyPostcode(typed.text("postcode")),
    travelRadiusKm: typed.whole("travelRadiusKm", "Max reisafstand", 0, 1000),
    hourlyRateMinCents,
    hourlyRateMaxCents,
    notes: optional("notes"),
  };
  const problem =
    typed.problem() ?? (await sharedEmailProblem("chef", { id: chefId, email: opened.email }, form, set.email));
  if (problem) return { ok: false, error: problem };

  const changed = changedFields(set, opened);
  // Checked against each other, so saved together.
  if ("hourlyRateMinCents" in changed || "hourlyRateMaxCents" in changed) {
    Object.assign(changed, { hourlyRateMinCents, hourlyRateMaxCents });
  }
  const saved = await db
    .update(chefs)
    .set({ ...changed, updatedAt: new Date() })
    .where(and(eq(chefs.id, chefId), isNull(chefs.deletedAt)))
    .returning({ id: chefs.id });
  if (saved.length === 0) return { ok: false, error: "Deze chef bestaat niet (meer)." };
  await recordAuditFromRequest({ userId: editorUserId, action: "chefs.update", resource: "chefs", resourceId: chefId });
  return { ok: true };
}
