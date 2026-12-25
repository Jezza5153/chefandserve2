/**
 * What the office changes on a client. The page reads its forms, the assistant reads one field at a time
 * (`clients.update`), and both save with `changeClient`.
 */
import { and, eq, isNull } from "drizzle-orm";

import { recordAuditFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { clients, clientStatusEnum, type ClientIntel } from "@/lib/db/schema";
import { CLIENT_TAG_OPTIONS, CLIENT_TYPE_OPTIONS } from "@/lib/domain/client-taxonomy";
import { CHANGED_MEANWHILE, judgementWith, optional, readFields, some, stillAs, whatChanges, type ChangeResult, type Fields, type SetOf, type Typed } from "@/lib/domain/edit-record";
import { BRIEFING_LABEL } from "@/lib/domain/klant-briefing";
import { sharedEmailProblem } from "@/lib/domain/shared-email";
import { changedFields } from "@/lib/typed-fields";

/** What applies when the field is left empty. */
const DEFAULT_TERM_DAYS = 14;

export const CLIENT_FIELDS = {
  companyName: { label: "Bedrijfsnaam", read: (t: Typed) => t.required("companyName", "Bedrijfsnaam") },
  status: { label: "Status", read: (t: Typed) => t.choice("status", "Status", clientStatusEnum.enumValues) ?? undefined },
  contactName: optional("Contactpersoon"),
  email: { label: "E-mail", read: (t: Typed) => t.email("email", "E-mail") },
  phone: optional("Telefoon"),
  address: optional("Adres"),
  city: optional("Stad"),
  kvk: optional("KvK-nummer"),
  btw: optional("Btw / VAT"),
  billingEmail: { label: "Factuur-e-mail", read: (t: Typed) => t.email("billingEmail", "Factuur-e-mail") },
  // The same bounds as when a client asks for another term.
  paymentTermsDays: {
    label: "Betalingstermijn (dagen)",
    read: (t: Typed) => t.whole("paymentTermsDays", "Betalingstermijn (dagen)", 0, 120) ?? DEFAULT_TERM_DAYS,
  },
  notes: optional("Notities"),
  clientType: { label: "Klanttype", read: (t: Typed) => t.choice("clientType", "Klanttype", CLIENT_TYPE_OPTIONS.map((o) => o.value)) },
  clientTags: {
    label: "Tags",
    read: (_: Typed, form: FormData) => some(CLIENT_TAG_OPTIONS.map((o): string => o.value).filter((tag) => form.getAll("clientTags").includes(tag))),
  },
  // What a chef reads who comes to work there.
  arrivalInstructions: optional(BRIEFING_LABEL.arrivalInstructions),
  parkingInfo: optional(BRIEFING_LABEL.parkingInfo),
  dressCodeDefault: optional(BRIEFING_LABEL.dressCodeDefault),
  bringAlong: optional(BRIEFING_LABEL.bringAlong),
  // The judgement of the office. In the database these six are one column, `intel`.
  bestChefType: optional("Beste chef-type"),
  caresAbout: optional("Geeft echt om"),
  hiddenRisk: optional("Verborgen risico"),
  commercialValue: optional("Commerciële waarde"),
  relationshipStatus: optional("Relatie-status"),
  nextBestAction: optional("Volgende actie"),
} satisfies Fields;

export type ClientField = keyof typeof CLIENT_FIELDS;
export type ClientSet = SetOf<typeof CLIENT_FIELDS>;
export const isClientField = (name: string): name is ClientField => Object.hasOwn(CLIENT_FIELDS, name);
export const readClientForm = (form: FormData, fields: readonly ClientField[]) => readFields(CLIENT_FIELDS, form, fields);

export const CLIENT_BRIEFING = ["arrivalInstructions", "parkingInfo", "dressCodeDefault", "bringAlong"] as const satisfies readonly ClientField[];
export const CLIENT_JUDGEMENT = ["bestChefType", "caresAbout", "hiddenRisk", "commercialValue", "relationshipStatus", "nextBestAction"] as const satisfies readonly (keyof ClientIntel & ClientField)[];
const isJudgement = (field: ClientField): field is (typeof CLIENT_JUDGEMENT)[number] => (CLIENT_JUDGEMENT as readonly string[]).includes(field);

type ClientRow = typeof clients.$inferSelect;
/** What stands in a field now. */
export const clientValue = (client: ClientRow, field: ClientField): unknown => (isJudgement(field) ? (client.intel?.[field] ?? null) : client[field]);

export const findClientRow = async (clientId: string): Promise<ClientRow | undefined> =>
  (await db.select().from(clients).where(and(eq(clients.id, clientId), isNull(clients.deletedAt))))[0];

export type ChangeClientResult = ChangeResult<typeof CLIENT_FIELDS>;

/**
 * Saves these fields of a client, and only what differs from what stands there. With `onlyIf` nothing is
 * saved unless those fields still hold exactly that.
 */
export async function changeClient(args: {
  clientId: string;
  set: ClientSet;
  onlyIf?: ClientSet;
  editorUserId: string;
  /** The name of the line in the log. */
  action?: string;
  /** Stands in the log as well, and then there is a line also when nothing changed. */
  note?: object;
}): Promise<ChangeClientResult> {
  const { clientId, set, onlyIf = {}, editorUserId, action = "clients.update", note } = args;
  const client = await findClientRow(clientId);
  if (!client) return { ok: false, error: "Deze klant bestaat niet (meer)." };
  const change = whatChanges<typeof CLIENT_FIELDS>(set, onlyIf, (field) => clientValue(client, field));
  if (!change) return { ok: false, error: CHANGED_MEANWHILE };
  const { changed, now } = change;
  if (now.companyName === null || now.companyName === "") return { ok: false, error: "Bedrijfsnaam: vul dit veld in." };

  if (changed.length > 0) {
    const judged = changed.filter(isJudgement);
    const columns = {
      ...Object.fromEntries(changed.filter((field) => !isJudgement(field)).map((field) => [field, now[field]])),
      ...(judged.length > 0 && { intel: judgementWith<ClientIntel>(client.intel, Object.fromEntries(judged.map((field) => [field, now[field]]))) }),
    } as Partial<ClientRow>;
    const [saved] = await db
      .update(clients)
      .set({ ...columns, updatedAt: new Date() })
      .where(and(eq(clients.id, clientId), isNull(clients.deletedAt), ...stillAs<ClientRow>(clients, client, Object.keys(columns) as (keyof ClientRow)[])))
      .returning({ id: clients.id });
    if (!saved) return { ok: false, error: CHANGED_MEANWHILE };
  }
  if (changed.length > 0 || note) {
    await recordAuditFromRequest({ userId: editorUserId, action, resource: "clients", resourceId: clientId, after: { changed, ...note } });
  }
  return { ok: true, id: clientId, name: now.companyName ?? client.companyName, ...change };
}

const BASICS = [
  "companyName", "status", "contactName", "email", "phone", "address", "city", "kvk", "btw", "billingEmail", "paymentTermsDays", "notes",
] as const satisfies readonly ClientField[];

/** What the form with the company details opens with. */
export const clientBasics = (client: ClientRow) => Object.fromEntries(BASICS.map((field) => [field, client[field]])) as Pick<ClientRow, (typeof BASICS)[number]>;
export type ClientBasics = ReturnType<typeof clientBasics>;

/**
 * Saves the company details of a client. Every field is checked first: one mistake and nothing is saved.
 * Only what differs from `opened` is written, so what a colleague saved in the meantime stays.
 */
export async function updateClientBasics(args: {
  clientId: string;
  form: FormData;
  opened: ClientBasics;
  editorUserId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { clientId, form, opened, editorUserId } = args;
  const read = readClientForm(form, BASICS);
  const problem = read.problem ?? (await sharedEmailProblem("client", { id: clientId, email: opened.email }, form, read.set.email ?? null));
  if (problem) return { ok: false, error: problem };
  const res = await changeClient({ clientId, set: changedFields(read.set, opened), editorUserId });
  return res.ok ? { ok: true } : res;
}
