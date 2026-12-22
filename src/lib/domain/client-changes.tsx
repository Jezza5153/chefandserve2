/**
 * Decisions on what a klant asked to change about the company or a recurring shift
 * (`client_change_requests`). The klant side of chef-profile-changes.tsx.
 *
 * Company fields are applied on approval. A recurring shift (`template:<id>`) carries
 * no new value, only a reason: a person has to change the pattern. The klant then reads
 * "akkoord, wij passen het aan", never "doorgevoerd".
 */
import { and, eq, inArray, ne } from "drizzle-orm";

import { recordAuditCore, stampFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { clientChangeRequests, clients, shiftTemplates, users } from "@/lib/db/schema";
import { withTx } from "@/lib/db/tx";
import { recipientsForClient } from "@/lib/domain/client-recipients";
import { sendEmail } from "@/lib/email";
import { isValidEmail } from "@/lib/forms/validation";
import { enqueueIntegrationEvent, recordEmailMessage } from "@/lib/integrations";
import { formatShiftRole } from "@/lib/labels";
import { formatPattern } from "@/lib/shift-template-format";

const FIELD_LABELS: Record<string, string> = {
  companyName: "Bedrijfsnaam",
  kvk: "KvK-nummer",
  btw: "BTW-nummer",
  paymentTermsDays: "Betaaltermijn",
  billingAddress: "Factuuradres",
  authEmail: "Inlog-e-mailadres",
};

/** Text fields that go into the clients column of the same name. */
const TEXT_FIELDS = ["companyName", "kvk", "btw", "billingAddress"];

/** The recurring shift a request is about, or null for company data. */
export function requestedTemplateId(field: string): string | null {
  return field.startsWith("template:") ? field.slice("template:".length) : null;
}

/** What each request is about, in words for klant and office. */
export async function clientChangeLabels(fields: string[]): Promise<Map<string, string>> {
  const ids = fields.map(requestedTemplateId).filter((id) => id !== null);
  const patterns = ids.length
    ? await db.select().from(shiftTemplates).where(inArray(shiftTemplates.id, ids))
    : [];
  return new Map(
    fields.map((field) => {
      const id = requestedTemplateId(field);
      const t = patterns.find((p) => p.id === id);
      if (t) return [field, `Vaste dienst: ${formatPattern(t)} · ${formatShiftRole(t.roleNeeded)}`];
      return [field, id ? "Vaste dienst" : (FIELD_LABELS[field] ?? "Gegevens")];
    }),
  );
}

export type DecideClientChangeResult =
  /** `applied`: the approved value is in place. False: a person still has to do it. */
  | { ok: true; applied: boolean }
  | { ok: false; reason: "request-gone" | "ongeldig-emailadres" | "emailadres-in-gebruik" };

export async function decideClientChange(args: {
  requestId: string;
  clientId: string;
  decidedBy: string;
  decision: "approved" | "rejected";
  decisionNotes?: string | null;
}): Promise<DecideClientChangeResult> {
  const { requestId, clientId, decidedBy, decision } = args;
  const decisionNotes = args.decisionNotes?.trim() || null;

  const [req] = await db
    .select()
    .from(clientChangeRequests)
    .where(eq(clientChangeRequests.id, requestId))
    .limit(1);
  if (!req || req.clientId !== clientId || req.status !== "pending") {
    return { ok: false, reason: "request-gone" };
  }
  const [client] = await db
    .select({ userId: clients.userId })
    .from(clients)
    .where(eq(clients.id, clientId))
    .limit(1);
  const userId = client?.userId ?? null;

  // Validate the proposed value BEFORE applying (no raw DB throw on bad input).
  // authEmail is the klant login address — validate format + uniqueness.
  const proposedEmail =
    decision === "approved" && req.field === "authEmail"
      ? String(req.proposedValue ?? "").trim().toLowerCase()
      : null;
  if (proposedEmail !== null) {
    if (!isValidEmail(proposedEmail)) return { ok: false, reason: "ongeldig-emailadres" };
    // users.email is UNIQUE — a clash would 500 inside the tx. Exclude the
    // klant's own linked user.
    const clash = await db
      .select({ id: users.id })
      .from(users)
      .where(
        userId
          ? and(eq(users.email, proposedEmail), ne(users.id, userId))
          : eq(users.email, proposedEmail),
      )
      .limit(1);
    if (clash.length > 0) return { ok: false, reason: "emailadres-in-gebruik" };
  }

  // Atomic: apply the field change + flip the status in ONE tx (so a partial
  // apply can't outlive a failed/stale transition). Audit commits in the same tx.
  const auditBase = await stampFromRequest({
    userId: decidedBy,
    action: decision === "approved" ? "client.change_approved" : "client.change_rejected",
    resource: "client_change_requests",
    resourceId: requestId,
    after: { field: req.field, decision, decisionNotes },
  });
  const applied = await withTx(async (tx) => {
    // Guard first: only a still-pending request flips. Zero rows → stale.
    const flipped = await tx
      .update(clientChangeRequests)
      .set({
        status: decision,
        decidedAt: new Date(),
        decidedBy,
        decisionNotes,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(clientChangeRequests.id, requestId),
          eq(clientChangeRequests.status, "pending"),
        ),
      )
      .returning({ id: clientChangeRequests.id });
    if (flipped.length === 0) return null;
    await recordAuditCore(auditBase, tx);

    if (decision === "rejected" || req.proposedValue === null) return false;
    if (req.field === "authEmail") {
      // Auth email lives on users — update it (klant logs in with new email).
      if (!userId || !proposedEmail) return false;
      await tx
        .update(users)
        .set({ email: proposedEmail, updatedAt: new Date() })
        .where(eq(users.id, userId));
      return true;
    }
    if (req.field === "paymentTermsDays") {
      await tx
        .update(clients)
        .set({ paymentTermsDays: Number(req.proposedValue), updatedAt: new Date() })
        .where(eq(clients.id, clientId));
      return true;
    }
    if (TEXT_FIELDS.includes(req.field)) {
      await tx
        .update(clients)
        .set({ [req.field]: String(req.proposedValue), updatedAt: new Date() })
        .where(eq(clients.id, clientId));
      return true;
    }
    return false;
  });
  if (applied === null) return { ok: false, reason: "request-gone" };

  if (applied) {
    await enqueueIntegrationEvent({
      provider: "internal",
      eventType: "client.updated",
      entityType: "client",
      entityId: clientId,
      payload: { field: req.field, value: req.proposedValue },
      idempotencyKey: `client.updated:${clientId}:change:${requestId}`,
    });
  }

  // Outcome email to the klant — routes through recipientsForClient (the
  // single klant email seam), never a hard-coded client.email.
  const to = await recipientsForClient(clientId, "generic");
  if (to.length > 0) {
    const label = (await clientChangeLabels([req.field])).get(req.field)!;
    const agreed = decision === "approved" && !applied;
    const send = await sendEmail({
      to,
      subject: agreed
        ? `Akkoord, wij passen het aan: ${label}`
        : applied
          ? `Wijziging doorgevoerd: ${label}`
          : `Wijzigingsverzoek niet doorgevoerd: ${label}`,
      react: (
        <div>
          <h1>
            {agreed
              ? "Akkoord, wij passen het aan"
              : applied
                ? "Je wijziging is doorgevoerd"
                : "Je wijzigingsverzoek is niet doorgevoerd"}
          </h1>
          <p>
            <strong>Onderdeel:</strong> {label}
            {applied ? (
              <>
                <br />
                <strong>Nieuwe waarde:</strong> {String(req.proposedValue)}
              </>
            ) : null}
            {decisionNotes ? (
              <>
                <br />
                <strong>Toelichting van Chef &amp; Serve:</strong> {decisionNotes}
              </>
            ) : null}
          </p>
          {agreed ? (
            <p>
              Wij gaan ermee aan de slag. Tot die tijd blijft alles zoals het nu is. Zodra het is
              aangepast, zie je het in het portaal.
            </p>
          ) : null}
          <p>Vragen? Mail of bel het kantoor — we helpen je graag.</p>
        </div>
      ),
    });
    if (send.ok) {
      for (const addr of to) {
        await recordEmailMessage({
          providerMessageId: send.id,
          toEmail: addr,
          template: "ClientChangeOutcomeInline",
          eventKey: "generic",
          entityType: "client_change_requests",
          entityId: requestId,
        });
      }
    }
  }

  return { ok: true, applied };
}
