import { desc, eq, inArray } from "drizzle-orm";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";

import { db } from "@/lib/db/client";
import { recordAuditFromRequest } from "@/lib/audit";
import {
  chefs,
  clientChangeRequests,
  clientSubmissions,
  clients,
  users,
} from "@/lib/db/schema";
import { clientChangeLabels, decideClientChange } from "@/lib/domain/client-changes";
import { buildClientTrends, getClientRecentShifts, getClientSummary } from "@/lib/domain/client-history";
import { clientDocTypes, listClientDocuments } from "@/lib/domain/client-documents";
import { computeClientHealth } from "@/lib/domain/client-health";
import { getClientIntelSnapshot } from "@/lib/domain/intel";
import { getLegacyForClient } from "@/lib/domain/legacy-ops";
import { setKlantBriefingVeld, voorstellenUitNotities, type BriefingVeld } from "@/lib/domain/klant-briefing";
import { getClientDailySeries } from "@/lib/domain/metrics-history";
import {
  activatePortalUser,
  disablePortalUser,
  inviteClientToPortal,
} from "@/lib/domain/portal-invites";
import { formatDutchDay } from "@/lib/dutch-time";
import { requirePermission } from "@/lib/permissions";
import { DetailShell } from "@/components/ui/DetailShell";
import { BasicsForm } from "./_components/BasicsForm";
import { ChangeRequestsSection } from "./_components/ChangeRequestsSection";
import { ClientDocumentsSection } from "./_components/ClientDocumentsSection";
import { ClientShiftsSection } from "./_components/ClientShiftsSection";
import { ClientTypeSection } from "./_components/ClientTypeSection";
import { ClientHealthCard } from "./_components/ClientHealthCard";
import { KlantBreinCard } from "./_components/KlantBreinCard";
import { BriefingSection } from "./_components/BriefingSection";
import { KlantPatronenCard } from "./_components/KlantPatronenCard";
import { KlantSnapshotCard } from "./_components/KlantSnapshotCard";
import { KnowledgeNotesCard } from "@/components/admin/KnowledgeNotesCard";
import { latestLegacyNoteLine } from "@/lib/legacy-notes";
import { Klant360 } from "./_components/Klant360";
import { PortalAccessSection } from "./_components/PortalAccessSection";

export const metadata = { title: "Klant" };

export default async function ClientDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; err?: string }>;
}) {
  await requirePermission("clients", "write");
  const { id } = await params;
  const sp = await searchParams;
  const changeResult = CHANGE_RESULT[sp.ok ?? sp.err ?? ""];

  const client = await db.query.clients.findFirst({ where: eq(clients.id, id) });
  if (!client) notFound();

  const sourceSubmission = client.sourceSubmissionId
    ? await db.query.clientSubmissions.findFirst({
        where: eq(clientSubmissions.id, client.sourceSubmissionId),
      })
    : null;

  const portalUser = client.userId
    ? await db.query.users.findFirst({ where: eq(users.id, client.userId) })
    : null;

  // PR-KLANT-1: change requests (pending first, then recent decisions).
  const changeRequests = await db
    .select()
    .from(clientChangeRequests)
    .where(eq(clientChangeRequests.clientId, id))
    .orderBy(desc(clientChangeRequests.createdAt))
    .limit(25);
  const pendingChanges = changeRequests.filter((r) => r.status === "pending");
  const decidedChanges = changeRequests.filter((r) => r.status !== "pending");
  const changeLabels = await clientChangeLabels(changeRequests.map((r) => r.field));

  // PR-2B: resolve favorite/blocked chef names for display.
  const relatedChefIds = [
    ...(client.favoriteChefIds ?? []),
    ...(client.blockedChefIds ?? []),
  ];
  const relatedChefs = relatedChefIds.length
    ? await db
        .select({ id: chefs.id, fullName: chefs.fullName })
        .from(chefs)
        .where(inArray(chefs.id, relatedChefIds))
    : [];
  const chefNameById = new Map(relatedChefs.map((c) => [c.id, c.fullName]));

  // KPI-3: Klant 360 — live point-in-time summary + 8-week snapshot trends.
  // PR-INTEL: booking patterns + chef relationships (weekday histogram, role mix, vaste chefs).
  const [clientSummary, clientSeries, snapshot, recentShifts, clientDocs, docTypes, legacyKlant] =
    await Promise.all([
      getClientSummary(id),
      getClientDailySeries(id, 90),
      getClientIntelSnapshot(id),
      getClientRecentShifts(id),
      listClientDocuments(id),
      clientDocTypes(id),
      getLegacyForClient(id),
    ]);
  const briefingVoorstellen = voorstellenUitNotities(client.notes);
  if (!snapshot) notFound();
  const clientTrends = buildClientTrends(clientSeries);
  // Klant 360 verdict — "goede klant?" (computed inline; summary + status already loaded).
  const clientHealth = computeClientHealth({
    status: client.status,
    completedShifts: clientSummary.completedShifts,
    upcomingShifts: clientSummary.upcomingShifts,
    marginCents: clientSummary.marginCents,
    spendCents: clientSummary.spendCents,
    repeatChefs: clientSummary.repeatChefs,
    ratingsGiven: clientSummary.ratingsGiven,
    pendingSignoff: clientSummary.pendingSignoff,
    signoffAvgHours: clientSummary.signoffAvgHours,
  });

  /**
   * Briefing opslaan — het enige deel van het dossier dat de chef te zien krijgt.
   * Bewust per veld en met de hand: de notities bevatten tarieven en blacklist-redenen,
   * dus er gaat niets automatisch over de grens.
   */
  async function updateBriefing(formData: FormData) {
    "use server";
    const session = await requirePermission("clients", "write");
    const velden: BriefingVeld[] = ["arrivalInstructions", "parkingInfo", "dressCodeDefault", "bringAlong"];
    for (const veld of velden) {
      await setKlantBriefingVeld(id, veld, String(formData.get(veld) ?? ""));
    }
    await recordAuditFromRequest({
      userId: session.user.id,
      action: "clients.briefing_updated",
      resource: "clients",
      resourceId: id,
      after: { ingevuld: velden.filter((v) => String(formData.get(v) ?? "").trim()).length },
    }).catch(() => {});
    redirect(`/admin/business/clients/${id}`);
  }

  // PR-2B: set client_type + client_tags (the "wat voor klant" signal).
  async function updateClientType(formData: FormData) {
    "use server";
    const session = await requirePermission("clients", "write");
    const clientType = String(formData.get("clientType") ?? "").trim() || null;
    const clientTags = formData.getAll("clientTags").map(String).filter(Boolean);
    await db
      .update(clients)
      .set({
        clientType,
        clientTags: clientTags.length ? clientTags : null,
        updatedAt: new Date(),
      })
      .where(eq(clients.id, id));
    await recordAuditFromRequest({
      userId: session.user.id,
      action: "clients.update_type",
      resource: "clients",
      resourceId: id,
      after: { clientType, clientTags },
    });
    redirect(`/admin/business/clients/${id}`);
  }

  // PR-2B: remove a chef from the favorite/blocked list (set it on a shift).
  async function removeClientChef(formData: FormData) {
    "use server";
    const session = await requirePermission("clients", "write");
    const chefId = String(formData.get("chefId") ?? "");
    const kind = String(formData.get("kind") ?? "");
    if (!chefId) return;
    const current =
      (kind === "blocked" ? client!.blockedChefIds : client!.favoriteChefIds) ?? [];
    const next = current.filter((x) => x !== chefId);
    await db
      .update(clients)
      .set(kind === "blocked" ? { blockedChefIds: next } : { favoriteChefIds: next })
      .where(eq(clients.id, id));
    await recordAuditFromRequest({
      userId: session.user.id,
      action: kind === "blocked" ? "clients.unblock_chef" : "clients.unfavorite_chef",
      resource: "clients",
      resourceId: id,
      after: { chefId },
    });
    redirect(`/admin/business/clients/${id}`);
  }

  async function doInviteToPortal() {
    "use server";
    const session = await requirePermission("clients", "write");
    const result = await inviteClientToPortal(id, session.user.id);
    if (!result.ok) throw new Error(result.error);
    redirect(`/admin/business/clients/${id}`);
  }
  async function doActivatePortal() {
    "use server";
    const session = await requirePermission("clients", "write");
    if (!client!.userId) throw new Error("Client has no portal user yet");
    await activatePortalUser(client!.userId, session.user.id);
    redirect(`/admin/business/clients/${id}`);
  }
  async function doDisablePortal() {
    "use server";
    const session = await requirePermission("clients", "write");
    if (!client!.userId) return;
    await disablePortalUser(client!.userId, session.user.id);
    redirect(`/admin/business/clients/${id}`);
  }
  // One-click: create + activate (+ welcome mail) so there's no invited-but-can't-login limbo.
  async function doInviteAndActivate() {
    "use server";
    const session = await requirePermission("clients", "write");
    const invited = await inviteClientToPortal(id, session.user.id);
    if (!invited.ok) throw new Error(invited.error);
    await activatePortalUser(invited.userId, session.user.id);
    redirect(`/admin/business/clients/${id}`);
  }

  // PR-INTEL: "Maarten's brein" — the six judgment fields the AI reasons over.
  async function saveClientIntel(formData: FormData) {
    "use server";
    await requirePermission("clients", "write");
    const f = (k: string) => String(formData.get(k) ?? "").trim() || undefined;
    const intel = {
      bestChefType: f("bestChefType"),
      caresAbout: f("caresAbout"),
      hiddenRisk: f("hiddenRisk"),
      commercialValue: f("commercialValue"),
      relationshipStatus: f("relationshipStatus"),
      nextBestAction: f("nextBestAction"),
    };
    await db.update(clients).set({ intel, updatedAt: new Date() }).where(eq(clients.id, id));
    await recordAuditFromRequest({ action: "clients.intel_updated", resource: "clients", resourceId: id });
    revalidatePath(`/admin/business/clients/${id}`);
  }

  async function updateBasics(formData: FormData) {
    "use server";
    const session = await requirePermission("clients", "write");
    const companyName = String(formData.get("companyName") ?? "").trim();
    const contactName = String(formData.get("contactName") ?? "").trim() || null;
    const email =
      String(formData.get("email") ?? "").trim().toLowerCase() || null;
    const phone = String(formData.get("phone") ?? "").trim() || null;
    const address = String(formData.get("address") ?? "").trim() || null;
    const city = String(formData.get("city") ?? "").trim() || null;
    const kvk = String(formData.get("kvk") ?? "").trim() || null;
    const btw = String(formData.get("btw") ?? "").trim() || null;
    const billingEmail =
      String(formData.get("billingEmail") ?? "").trim().toLowerCase() || null;
    const paymentTermsDays = formData.get("paymentTermsDays")
      ? Number(formData.get("paymentTermsDays"))
      : 14;
    const notes = String(formData.get("notes") ?? "").trim() || null;
    const status = String(formData.get("status") ?? "prospect") as
      | "prospect"
      | "active"
      | "paused"
      | "archived";

    await db
      .update(clients)
      .set({
        companyName,
        contactName,
        email,
        phone,
        address,
        city,
        kvk,
        btw,
        billingEmail,
        paymentTermsDays,
        notes,
        status,
        updatedAt: new Date(),
      })
      .where(eq(clients.id, id));

    await recordAuditFromRequest({
      userId: session.user.id,
      action: "clients.update",
      resource: "clients",
      resourceId: id,
    });

    redirect(`/admin/business/clients/${id}`);
  }

  async function decideRequest(formData: FormData, decision: "approved" | "rejected") {
    "use server";
    const session = await requirePermission("clients", "write");
    const requestId = String(formData.get("requestId") ?? "");
    if (!requestId) return;
    const res = await decideClientChange({
      requestId,
      clientId: id,
      decidedBy: session.user.id,
      decision,
      decisionNotes: String(formData.get("decisionNotes") ?? ""),
    });
    redirect(
      `/admin/business/clients/${id}?${
        !res.ok
          ? `err=${res.reason}`
          : `ok=change-${decision === "approved" && !res.applied ? "agreed" : decision}`
      }`,
    );
  }

  async function approveClientChange(formData: FormData) {
    "use server";
    await decideRequest(formData, "approved");
  }
  async function rejectClientChange(formData: FormData) {
    "use server";
    await decideRequest(formData, "rejected");
  }

  return (
    <DetailShell
      className="mx-auto max-w-3xl"
      backHref="/admin/business/clients"
      backLabel="Alle klanten"
      eyebrow="Klant-profiel"
      title={client.companyName}
      actions={<StatusBadge status={client.status} />}
    >
      {changeResult ? (
        <p className="mb-4 rounded border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          {changeResult}
        </p>
      ) : null}
      <p className="mt-1 text-xs text-ink-500">
        Toegevoegd{" "}
        {formatDutchDay(client.joinedAt, { dateStyle: "long" })}
        {sourceSubmission && (
          <>
            {" · "}
            <Link
              href={`/admin/business/inbox/client/${sourceSubmission.id}`}
              className="text-burgundy underline-offset-4 hover:underline"
            >
              via inbox
            </Link>
          </>
        )}
      </p>

      <ClientHealthCard verdict={clientHealth} />

      {/* PR-INTEL-P2: "Voor je belt" — composed brein + patronen glance; falls back
          to the newest oude-systeem notitie so it never claims ignorance while the
          notes are filled. */}
      <KlantSnapshotCard snapshot={snapshot} legacyHeadline={latestLegacyNoteLine(client.notes)} />

      {/* Kennis & notities — favorieten/blacklist met redenen, briefings en
          relatie-historie uit het oude systeem, read-first. */}
      <KnowledgeNotesCard notes={client.notes} />

      {/* PR-INTEL: Patronen & relaties — booking patterns + vaste chefs */}
      <BriefingSection
        huidig={{
          arrivalInstructions: client.arrivalInstructions,
          parkingInfo: client.parkingInfo,
          dressCodeDefault: client.dressCodeDefault,
          bringAlong: client.bringAlong,
        }}
        voorstellen={briefingVoorstellen}
        opslaan={updateBriefing}
      />

      <KlantPatronenCard patterns={snapshot.patterns} legacy={legacyKlant} />

      {/* PR-INTEL: Maarten's brein — the six judgment fields (internal-only) */}
      <KlantBreinCard intel={client.intel} saveAction={saveClientIntel} />

      <BasicsForm client={client} updateBasics={updateBasics} />

      {/* PR-2B: Klanttype + tags + favoriete / geblokkeerde chefs */}
      {/* KPI-3: Klant 360 — realized performance + 8-week trends */}
      <Klant360 clientSummary={clientSummary} clientTrends={clientTrends} />

      <ClientTypeSection
        client={client}
        chefNameById={chefNameById}
        updateClientType={updateClientType}
        removeClientChef={removeClientChef}
      />

      {/* Portal access */}
      <PortalAccessSection
        client={client}
        portalUser={portalUser ?? null}
        doInviteToPortal={doInviteToPortal}
        doInviteAndActivate={doInviteAndActivate}
        doActivatePortal={doActivatePortal}
        doDisablePortal={doDisablePortal}
      />

      {/* PR-KLANT-1: Wijzigingsverzoeken */}
      <ChangeRequestsSection
        pendingChanges={pendingChanges}
        decidedChanges={decidedChanges}
        approveClientChange={approveClientChange}
        rejectClientChange={rejectClientChange}
        clientChangeFieldLabel={(field) => changeLabels.get(field)!}
      />

      {/* K2: live drill-down — recent/upcoming shifts + documents & onboarding readiness.
          Facturen + betaalstatus stays out (invoicing chat's lane). */}
      <ClientShiftsSection shifts={recentShifts} clientId={id} />
      <ClientDocumentsSection
        documents={clientDocs}
        onboardingStatus={client.onboardingStatus}
        hasRie={docTypes.has("rie_document")}
      />
    </DetailShell>
  );
}

/* ----- helpers ----- */
function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "active"
      ? "bg-emerald-100 text-emerald-700"
      : status === "prospect"
        ? "bg-amber-100 text-amber-700"
        : status === "paused"
          ? "bg-blue-100 text-blue-700"
          : "bg-bg-gray text-ink-500";
  const labels: Record<string, string> = {
    prospect: "Prospect",
    active: "Actief",
    paused: "Gepauzeerd",
    archived: "Gearchiveerd",
  };
  return (
    <span
      className={`rounded-full px-3 py-1 font-ui text-[10px] font-medium uppercase tracking-wider ${tone}`}
    >
      {labels[status] ?? status}
    </span>
  );
}

/** What a decision on a change request did, by the `ok` or `err` in the address. */
const CHANGE_RESULT: Record<string, string> = {
  "change-approved": "Wijziging doorgevoerd.",
  "change-agreed": "Akkoord gegeven. Er is nog niets veranderd: pas het nu zelf aan.",
  "change-rejected": "Verzoek afgewezen. Er is niets veranderd.",
  "request-gone": "Er is niets veranderd: dit verzoek is al behandeld of bestaat niet meer.",
  "ongeldig-emailadres": "Er is niets veranderd: het nieuwe e-mailadres klopt niet.",
  "emailadres-in-gebruik": "Er is niets veranderd: dat e-mailadres is al in gebruik.",
};
