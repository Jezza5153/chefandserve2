/**
 * What the office changes on a chef. The page reads its form (`updateChefBasics`), the assistant reads one
 * field at a time (`chefs.update`), and both save with `changeChef`. BSN, IBAN, ID, date of birth and the
 * kind of contract are not in the list of fields, so nothing here can write those.
 */
import { and, eq, isNull } from "drizzle-orm";

import { recordAuditFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { chefs, chefStatusEnum, segmentEnum, vakniveauEnum, type ChefIntel } from "@/lib/db/schema";
import { CHANGED_MEANWHILE, judgementWith, optional, readFields, some, stillAs, whatChanges, type ChangeResult, type Fields, type SetOf, type Typed } from "@/lib/domain/edit-record";
import { settleDataRequests } from "@/lib/domain/profile-data-requests";
import { sharedEmailProblem } from "@/lib/domain/shared-email";
import { sanitizeSkillTags } from "@/lib/domain/skill-tags";
import { changedFields } from "@/lib/typed-fields";

/** The Dutch "1011 AB", so the search for a place on the map gets one shape. Anything else stays as typed. */
function tidyPostcode(typed: string): string | null {
  const dutch = typed.toUpperCase().replace(/\s+/g, "").match(/^(\d{4})([A-Z]{2})$/);
  return dutch ? `${dutch[1]} ${dutch[2]}` : typed.toUpperCase() || null;
}

export const CHEF_FIELDS = {
  fullName: { label: "Volledige naam", read: (t: Typed) => t.required("fullName", "Volledige naam") },
  status: { label: "Status", read: (t: Typed) => t.choice("status", "Status", chefStatusEnum.enumValues) ?? undefined },
  email: { label: "E-mail", read: (t: Typed) => t.email("email", "E-mail") },
  phone: optional("Telefoon"),
  city: optional("Stad / regio"),
  yearsExperience: { label: "Jaren ervaring", read: (t: Typed) => t.whole("yearsExperience", "Jaren ervaring", 0, 70) },
  vakniveau: { label: "Vakniveau", read: (t: Typed) => t.choice("vakniveau", "Vakniveau", vakniveauEnum.enumValues) },
  segments: { label: "Segmenten", read: (_: Typed, form: FormData) => some(segmentEnum.enumValues.filter((s) => form.getAll("segments").includes(s))) },
  // Only tags of the fixed list: matching and the assistant search on those.
  skillTags: { label: "Vaardigheden", read: (_: Typed, form: FormData) => some(sanitizeSkillTags(form.getAll("skillTags").map(String))) },
  specialties: optional("Specialties"),
  languages: { label: "Talen", read: (t: Typed) => some(t.text("languages").split(",").map((l) => l.trim()).filter(Boolean)) },
  street: optional("Straat"),
  houseNumber: optional("Huisnummer"),
  postcode: { label: "Postcode", read: (t: Typed) => tidyPostcode(t.text("postcode")) },
  travelRadiusKm: { label: "Max reisafstand", read: (t: Typed) => t.whole("travelRadiusKm", "Max reisafstand", 0, 1000) },
  hourlyRateMinCents: { label: "Tarief van", read: (t: Typed) => t.rate("hourlyRateMinEur", "Tarief van") },
  hourlyRateMaxCents: { label: "Tarief tot", read: (t: Typed) => t.rate("hourlyRateMaxEur", "Tarief tot") },
  notes: optional("Interne notities"),
  whatsappEnabled: { label: "WhatsApp", read: (t: Typed) => t.text("whatsappEnabled") === "true" },
  ownerTags: {
    label: "Eigen labels",
    read: (t: Typed) => some([...new Set(t.text("ownerTags").split(",").map((tag) => tag.trim().slice(0, 40)).filter(Boolean))].slice(0, 40)),
  },
  // The judgement of the office. In the database these six are one column, `intel`.
  bestUsedFor: optional("Best ingezet voor"),
  notIdealFor: optional("Niet ideaal voor"),
  motivatedBy: optional("Gemotiveerd door"),
  needsFromMaarten: optional("Nodig van Maarten"),
  riskIfIgnored: optional("Risico als genegeerd"),
  nextBestAction: optional("Volgende actie"),
} satisfies Fields;

export type ChefField = keyof typeof CHEF_FIELDS;
export type ChefSet = SetOf<typeof CHEF_FIELDS>;
export const isChefField = (name: string): name is ChefField => Object.hasOwn(CHEF_FIELDS, name);

export const readChefForm = (form: FormData, fields: readonly ChefField[]) => readFields(CHEF_FIELDS, form, fields);

export const JUDGEMENT = ["bestUsedFor", "notIdealFor", "motivatedBy", "needsFromMaarten", "riskIfIgnored", "nextBestAction"] as const satisfies readonly (keyof ChefIntel & ChefField)[];
const isJudgement = (field: ChefField): field is (typeof JUDGEMENT)[number] => (JUDGEMENT as readonly string[]).includes(field);

type ChefRow = typeof chefs.$inferSelect;
/** What stands in a field now. */
export const chefValue = (chef: ChefRow, field: ChefField): unknown => (isJudgement(field) ? (chef.intel?.[field] ?? null) : chef[field]);

export const findChefRow = async (chefId: string): Promise<ChefRow | undefined> =>
  (await db.select().from(chefs).where(and(eq(chefs.id, chefId), isNull(chefs.deletedAt))))[0];

export type ChangeChefResult = ChangeResult<typeof CHEF_FIELDS>;

/**
 * Saves these fields of a chef, and only what differs from what stands there. With `onlyIf` nothing is
 * saved unless those fields still hold exactly that.
 */
export async function changeChef(args: {
  chefId: string;
  set: ChefSet;
  onlyIf?: ChefSet;
  editorUserId: string;
  /** The name of the line in the log. */
  action?: string;
}): Promise<ChangeChefResult> {
  const { chefId, set, onlyIf = {}, editorUserId, action = "chefs.update" } = args;
  const chef = await findChefRow(chefId);
  if (!chef) return { ok: false, error: "Deze chef bestaat niet (meer)." };
  const change = whatChanges<typeof CHEF_FIELDS>(set, onlyIf, (field) => chefValue(chef, field));
  if (!change) return { ok: false, error: CHANGED_MEANWHILE };
  const { changed, now } = change;
  if (changed.length === 0) return { ok: true, id: chefId, name: chef.fullName, ...change };
  if (now.fullName === null || now.fullName === "") return { ok: false, error: "Volledige naam: vul dit veld in." };

  // The two rates are checked against each other, so both have to stand there still.
  const rates = "hourlyRateMinCents" in now || "hourlyRateMaxCents" in now;
  const { hourlyRateMinCents: from, hourlyRateMaxCents: to } = { ...chef, ...now };
  if (rates && from !== null && to !== null && from > to) return { ok: false, error: "Tarief van: dit is hoger dan 'Tarief tot'." };

  const judged = changed.filter(isJudgement);
  const columns = {
    ...Object.fromEntries(changed.filter((field) => !isJudgement(field)).map((field) => [field, now[field]])),
    ...(judged.length > 0 && { intel: judgementWith<ChefIntel>(chef.intel, Object.fromEntries(judged.map((field) => [field, now[field]]))) }),
  } as Partial<ChefRow>;
  const read = new Set([...Object.keys(columns), ...(rates ? ["hourlyRateMinCents", "hourlyRateMaxCents"] : [])] as (keyof ChefRow)[]);
  // Only over what was just read: a colleague can have saved the same field in between.
  const [saved] = await db
    .update(chefs)
    .set({ ...columns, updatedAt: new Date() })
    .where(and(eq(chefs.id, chefId), isNull(chefs.deletedAt), ...stillAs<ChefRow>(chefs, chef, read)))
    .returning({ id: chefs.id });
  if (!saved) return { ok: false, error: CHANGED_MEANWHILE };
  await recordAuditFromRequest({ userId: editorUserId, action, resource: "chefs", resourceId: chefId, after: { changed } });
  await settleDataRequests(chefId);
  return { ok: true, id: chefId, name: now.fullName ?? chef.fullName, ...change };
}

const BASICS = [
  "fullName", "status", "email", "phone", "city", "yearsExperience", "vakniveau", "segments", "skillTags", "specialties", "languages",
  "street", "houseNumber", "postcode", "travelRadiusKm", "hourlyRateMinCents", "hourlyRateMaxCents", "notes",
] as const satisfies readonly ChefField[];

/** What the form "Bewerken" opens with. Nothing else of the chef: it travels to the browser and back with the button. */
export const chefBasics = (chef: ChefRow) => Object.fromEntries(BASICS.map((field) => [field, chef[field]])) as Pick<ChefRow, (typeof BASICS)[number]>;
export type ChefBasics = ReturnType<typeof chefBasics>;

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
  const read = readChefForm(form, BASICS);
  const { hourlyRateMinCents, hourlyRateMaxCents, email } = read.set;
  const tooHigh = hourlyRateMinCents != null && hourlyRateMaxCents != null && hourlyRateMinCents > hourlyRateMaxCents;
  const problem =
    [read.problem, tooHigh && "Tarief van: dit is hoger dan 'Tarief tot'."].filter(Boolean).join(" ") ||
    (await sharedEmailProblem("chef", { id: chefId, email: opened.email }, form, email ?? null));
  if (problem) return { ok: false, error: problem };

  const set = changedFields(read.set, opened);
  // Checked against each other, so saved together.
  if ("hourlyRateMinCents" in set || "hourlyRateMaxCents" in set) Object.assign(set, { hourlyRateMinCents, hourlyRateMaxCents });
  const res = await changeChef({ chefId, set, editorUserId });
  return res.ok ? { ok: true } : res;
}
