/** What the office changes on a client: the form with the company details. */
import { and, eq, isNull } from "drizzle-orm";

import { recordAuditFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { clients, clientStatusEnum } from "@/lib/db/schema";
import { sharedEmailProblem } from "@/lib/domain/shared-email";
import { changedFields, typedFields } from "@/lib/typed-fields";

/** What applies when the field is left empty. */
const DEFAULT_TERM_DAYS = 14;

/** What the form with the company details opens with. */
export const clientBasics = (client: typeof clients.$inferSelect) => ({
  companyName: client.companyName,
  status: client.status,
  contactName: client.contactName,
  email: client.email,
  phone: client.phone,
  address: client.address,
  city: client.city,
  kvk: client.kvk,
  btw: client.btw,
  billingEmail: client.billingEmail,
  paymentTermsDays: client.paymentTermsDays,
  notes: client.notes,
});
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
  const typed = typedFields(form);
  const optional = (field: string) => typed.text(field) || null;

  const set = {
    companyName: typed.required("companyName", "Bedrijfsnaam"),
    status: typed.choice("status", "Status", clientStatusEnum.enumValues) ?? undefined,
    contactName: optional("contactName"),
    email: typed.email("email", "E-mail"),
    phone: optional("phone"),
    address: optional("address"),
    city: optional("city"),
    kvk: optional("kvk"),
    btw: optional("btw"),
    billingEmail: typed.email("billingEmail", "Factuur-e-mail"),
    // The same bounds as when a client asks for another term.
    paymentTermsDays: typed.whole("paymentTermsDays", "Betalingstermijn", 0, 120) ?? DEFAULT_TERM_DAYS,
    notes: optional("notes"),
  };
  const problem =
    typed.problem() ?? (await sharedEmailProblem("client", { id: clientId, email: opened.email }, form, set.email));
  if (problem) return { ok: false, error: problem };

  const saved = await db
    .update(clients)
    .set({ ...changedFields(set, opened), updatedAt: new Date() })
    .where(and(eq(clients.id, clientId), isNull(clients.deletedAt)))
    .returning({ id: clients.id });
  if (saved.length === 0) return { ok: false, error: "Deze klant bestaat niet (meer)." };
  await recordAuditFromRequest({ userId: editorUserId, action: "clients.update", resource: "clients", resourceId: clientId });
  return { ok: true };
}
