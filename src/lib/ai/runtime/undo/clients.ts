/** Putting back what the assistant did on a client. */
import { stepsPerField, stillStands, type FieldStep } from "@/lib/ai/runtime/undo/fields";
import { undoKind, type AnyUndoKind } from "@/lib/ai/runtime/undo/kind";
import { changeClient, CLIENT_FIELDS, clientValue, findClientRow, type ClientField, type ClientSet } from "@/lib/domain/client-edit";
import type { Changed } from "@/lib/domain/edit-record";

export const clientSteps = (change: Changed<typeof CLIENT_FIELDS>) =>
  stepsPerField("client_fields", "clientId", change, (field) => `het veld "${CLIENT_FIELDS[field].label}"`);

export const clientsUndo: Record<string, AnyUndoKind> = {
  client_fields: undoKind<FieldStep<"clientId", ClientSet>>({
    right: { resource: "clients", action: "write" },
    still: async ({ clientId, now }) => {
      const client = await findClientRow(clientId);
      return client !== undefined && stillStands(now, (field) => clientValue(client, field as ClientField));
    },
    back: async ({ clientId, was, now }, userId) => (await changeClient({ clientId, set: was, onlyIf: now, editorUserId: userId })).ok,
  }),
};
