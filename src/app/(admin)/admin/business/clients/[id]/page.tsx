import { desc, eq, inArray, sql } from "drizzle-orm";
import Link from "next/link";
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
import { alsoElsewhere, goesNowTo, listContacts, mailRoutes, removeContact, saveContact } from "@/lib/domain/client-contacts";
import { buildClientTrends, getClientRecentShifts, getClientSummary } from "@/lib/domain/client-history";
import { clientDocTypes, listClientDocuments } from "@/lib/domain/client-documents";
import { changeClient, CLIENT_BRIEFING, CLIENT_JUDGEMENT, clientBasics, readClientForm, updateClientBasics } from "@/lib/domain/client-edit";
import { computeClientHealth } from "@/lib/domain/client-health";
import { copyWhatWasTyped, readDossier } from "@/lib/domain/dossier-notes";
import { isImpersonating } from "@/lib/domain/impersonation";
import { getClientIntelSnapshot } from "@/lib/domain/intel";
import { getLegacyForClient } from "@/lib/domain/legacy-ops";
import {
  aankomstAangepast,
  voorstellenUitNotities,
} from "@/lib/domain/klant-briefing";
import { getClientDailySeries } from "@/lib/domain/metrics-history";
import { originText } from "@/lib/domain/origin-label";
import {
  activatePortalUser,
  disablePortalUser,
  inviteClientToPortal,
  loginHolder,
} from "@/lib/domain/portal-invites";
import { formatDutchDay } from "@/lib/dutch-time";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";
import {
  activatedAnswer,
  answerUrl,
  INVITE_REFUSED,
  PORTAL_ANSWERS,
  shownAnswer,
  type Answer,
  type PortalAnswerCode,
} from "@/lib/portal-answers";
import { DossierNotes } from "@/components/dashboard/DossierNotes";
import { OfficeFacts } from "@/components/dashboard/OfficeFacts";
import { formatClientStatus } from "@/lib/labels";
import { DetailShell } from "@/components/ui/DetailShell";
import { AnswerNote } from "../../AnswerNote";
import { GiveAccessBack } from "../../GiveAccessBack";
import { BasicsForm } from "./_components/BasicsForm";
import { ChangeRequestsSection } from "./_components/ChangeRequestsSection";
import { ClientDocumentsSection } from "./_components/ClientDocumentsSection";
import { ClientShiftsSection } from "./_components/ClientShiftsSection";
import { ClientTypeSection } from "./_components/ClientTypeSection";
import { ClientHealthCard } from "./_components/ClientHealthCard";
import { ContactsSection } from "./_components/ContactsSection";
import { KlantBreinCard } from "./_components/KlantBreinCard";
import { BriefingSection } from "./_components/BriefingSection";
import { KlantPatronenCard } from "./_components/KlantPatronenCard";
import { KlantSnapshotCard } from "./_components/KlantSnapshotCard";
import { KnowledgeNotesCard } from "@/components/admin/KnowledgeNotesCard";
import { latestLegacyNoteLine } from "@/lib/legacy-notes";
import { Klant360 } from "./_components/Klant360";
import { PortalAccessSection } from "./_components/PortalAccessSection";

export const metadata = { title: "Klant" };

const clientUrl = (id: string, code: PortalAnswerCode) =>
  answerUrl(`/admin/business/clients/${id}`, PORTAL_ANSWERS, code);

/** After these the page also says where the mails of that contact go now. */
const CONTACT_ANSWERS = {
  contact_saved: { tone: "done", text: "Contactpersoon opgeslagen." },
  contact_removed: { tone: "done", text: "Contactpersoon verwijderd." },
} as const satisfies Record<string, Answer>;
const ANSWERS = { ...PORTAL_ANSWERS, ...CONTACT_ANSWERS };
const contactUrl = (id: string, code: keyof typeof CONTACT_ANSWERS, form: FormData) =>
  answerUrl(`/admin/business/clients/${id}?rol=${encodeURIComponent(String(form.get("role")))}`, CONTACT_ANSWERS, code);

export default async function ClientDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; err?: string; rol?: string }>;
}) {
  const session = await requirePermission("clients", "write");
  const { id } = await params;
  const sp = await searchParams;
  // Before reading anything: what the client changes after this moment is not on the screen.
  const openedAt = new Date().toISOString();

  const client = await db.query.clients.findFirst({ where: eq(clients.id, id) });
  if (!client) notFound();
  const by = { userId: session.user.id, rights: await effectivePermissionKeys(session) };
  const relatedChefIds = [
    ...(client.favoriteChefIds ?? []),
    ...(client.blockedChefIds ?? []),
  ];

  // Side by side: every query is a trip to the database, and none here needs the answer of another.
  const [
    dossier,
    sourceSubmission,
    portalUser,
    takenBy,
    { changeRequests, changeLabels },
    relatedChefs,
    clientSummary,
    clientSeries,
    snapshot,
    recentShifts,
    clientDocs,
    docTypes,
    legacyKlant,
    contacts,
    routes,
    aankomstOp,
  ] = await Promise.all([
    readDossier({ clientId: id }, client.notes, by.rights),
    client.sourceSubmissionId
      ? db.query.clientSubmissions.findFirst({
          where: eq(clientSubmissions.id, client.sourceSubmissionId),
        })
      : null,
    client.userId ? db.query.users.findFirst({ where: eq(users.id, client.userId) }) : null,
    sp.err === "login_taken" && client.email && !client.userId ? loginHolder(client.email, by.rights) : null,
    // PR-KLANT-1: change requests (pending first, then recent decisions).
    db
      .select()
      .from(clientChangeRequests)
      .where(eq(clientChangeRequests.clientId, id))
      .orderBy(desc(clientChangeRequests.createdAt))
      .limit(25)
      .then(async (rows) => ({
        changeRequests: rows,
        changeLabels: await clientChangeLabels(rows.map((r) => r.field)),
      })),
    // PR-2B: resolve favorite/blocked chef names for display.
    relatedChefIds.length
      ? db
          .select({ id: chefs.id, fullName: chefs.fullName })
          .from(chefs)
          .where(inArray(chefs.id, relatedChefIds))
      : [],
    // KPI-3: Klant 360 — live point-in-time summary + 8-week snapshot trends.
    // PR-INTEL: booking patterns + chef relationships (weekday histogram, role mix, vaste chefs).
    getClientSummary(id),
    getClientDailySeries(id, 90),
    getClientIntelSnapshot(id),
    getClientRecentShifts(id),
    listClientDocuments(id),
    clientDocTypes(id),
    getLegacyForClient(id),
    listContacts(id),
    mailRoutes(id),
    aankomstAangepast(id),
  ]);
  const pendingChanges = changeRequests.filter((r) => r.status === "pending");
  const decidedChanges = changeRequests.filter((r) => r.status !== "pending");
  const chefNameById = new Map(relatedChefs.map((c) => [c.id, c.fullName]));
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
    const { set } = readClientForm(formData, CLIENT_BRIEFING);
    // Always a line in the log: it also says that the office saw what the client changed.
    const res = await changeClient({ clientId: id, set, editorUserId: session.user.id, action: "clients.briefing_updated", note: { openedAt } });
    if (!res.ok) redirect(clientUrl(id, "just_changed"));
    redirect(clientUrl(id, "briefing_saved"));
  }

  // PR-2B: set client_type + client_tags (the "wat voor klant" signal).
  async function updateClientType(formData: FormData) {
    "use server";
    const session = await requirePermission("clients", "write");
    const { set, problem } = readClientForm(formData, ["clientType", "clientTags"]);
    const res = problem ? null : await changeClient({ clientId: id, set, editorUserId: session.user.id, action: "clients.update_type" });
    if (!res?.ok) redirect(clientUrl(id, "just_changed"));
    redirect(clientUrl(id, "type_saved"));
  }

  // PR-2B: remove a chef from the favorite/blocked list (set it on a shift).
  async function removeClientChef(formData: FormData) {
    "use server";
    const session = await requirePermission("clients", "write");
    const chefId = String(formData.get("chefId") ?? "");
    const kind = String(formData.get("kind") ?? "");
    if (!chefId) return;
    // Only this chef leaves the list. Whoever a colleague added in the meantime stays on it.
    const next = sql`array_remove(${kind === "blocked" ? clients.blockedChefIds : clients.favoriteChefIds}, ${chefId})`;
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
    redirect(clientUrl(id, kind === "blocked" ? "chef_unblocked" : "chef_unfavorited"));
  }

  async function doInviteToPortal() {
    "use server";
    const session = await requirePermission("clients", "write");
    if (await isImpersonating()) redirect(clientUrl(id, "viewing_as"));
    const invited = await inviteClientToPortal(id, session.user.id);
    if (!invited.ok) redirect(clientUrl(id, INVITE_REFUSED[invited.code ?? "gone"]));
    redirect(clientUrl(id, invited.alreadyActive ? "already_active" : "invited"));
  }
  async function doActivatePortal() {
    "use server";
    const session = await requirePermission("clients", "write");
    if (await isImpersonating()) redirect(clientUrl(id, "viewing_as"));
    if (!client!.userId) redirect(clientUrl(id, "activate_failed"));
    // The same action is behind "Toegang teruggeven". On a page from before the access was withdrawn the button said "Activeer".
    const onlyInvited = portalUser?.status !== "disabled";
    redirect(clientUrl(id, activatedAnswer(await activatePortalUser(client!.userId, session.user.id, { onlyInvited }))));
  }
  async function doDisablePortal() {
    "use server";
    const session = await requirePermission("clients", "write");
    if (await isImpersonating()) redirect(clientUrl(id, "viewing_as"));
    if (client!.userId) await disablePortalUser(client!.userId, session.user.id);
    redirect(clientUrl(id, "disabled"));
  }
  // One-click: create + activate (+ welcome mail) so there's no invited-but-can't-login limbo.
  async function doInviteAndActivate() {
    "use server";
    const session = await requirePermission("clients", "write");
    if (await isImpersonating()) redirect(clientUrl(id, "viewing_as"));
    const invited = await inviteClientToPortal(id, session.user.id);
    if (!invited.ok) redirect(clientUrl(id, INVITE_REFUSED[invited.code ?? "gone"]));
    redirect(clientUrl(id, activatedAnswer(await activatePortalUser(invited.userId, session.user.id, { onlyInvited: true }))));
  }

  // PR-INTEL: "Wat kantoor weet" — the six judgment fields the AI reasons over.
  async function saveClientIntel(formData: FormData) {
    "use server";
    const session = await requirePermission("clients", "write");
    const { set } = readClientForm(formData, CLIENT_JUDGEMENT);
    const res = await changeClient({ clientId: id, set, editorUserId: session.user.id, action: "clients.intel_updated" });
    redirect(clientUrl(id, res.ok ? "saved" : "just_changed"));
  }

  const opened = clientBasics(client);
  async function updateBasics(_previous: string | null, formData: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("clients", "write");
    const res = await updateClientBasics({ clientId: id, form: formData, opened, editorUserId: session.user.id });
    if (!res.ok) return res.error;
    await copyWhatWasTyped({ clientId: id }, session.user.id);
    redirect(clientUrl(id, "saved"));
  }

  async function saveClientContact(_previous: string | null, form: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("clients", "write");
    const res = await saveContact({ clientId: id, form, editorUserId: session.user.id });
    if (!res.ok) return res.error;
    redirect(contactUrl(id, "contact_saved", form));
  }
  async function removeClientContact(_previous: string | null, form: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("clients", "write");
    const res = await removeContact({ clientId: id, form, editorUserId: session.user.id });
    if (!res.ok) return res.error;
    redirect(contactUrl(id, "contact_removed", form));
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
      clientUrl(id, res.ok ? `change-${decision === "approved" && !res.applied ? "agreed" : decision}` : res.reason),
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

  const answer = shownAnswer(ANSWERS, sp);
  const elsewhere =
    answer === CONTACT_ANSWERS.contact_saved
      ? await alsoElsewhere(contacts.find((c) => c.role === sp.rol), await effectivePermissionKeys(session))
      : null;
  const contactChanged = Object.values<Answer | null>(CONTACT_ANSWERS).includes(answer);
  const cameFrom = originText(client.origin);

  return (
    <DetailShell
      className="mx-auto max-w-3xl"
      backHref="/admin/business/clients"
      backLabel="Alle klanten"
      eyebrow="Klant-profiel"
      title={client.companyName}
      actions={<StatusBadge status={client.status} />}
    >
      <AnswerNote
        answer={answer && elsewhere ? { ...answer, tone: "attention" } : answer}
        more={
          takenBy
            ? `Die is van ${takenBy}.`
            : contactChanged
              ? [goesNowTo(routes, String(sp.rol)), elsewhere].filter(Boolean).join(" ")
              : null
        }
      />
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
        {cameFrom ? <> · Kwam binnen via: {cameFrom}</> : null}
      </p>

      <ClientHealthCard verdict={clientHealth} />

      {/* PR-INTEL-P2: "Voor je belt" — composed brein + patronen glance; falls back
          to the newest oude-systeem notitie so it never claims ignorance while the
          notes are filled. */}
      <KlantSnapshotCard snapshot={snapshot} legacyHeadline={latestLegacyNoteLine(client.notes)} />

      {/* Kennis & notities — what the field says and no note does yet: favorieten/blacklist met
          redenen, briefings en relatie-historie, until the old block was copied. Read-first. */}
      <KnowledgeNotesCard notes={dossier.field} />
      <DossierNotes page="client" id={id} notes={dossier.notes} />
      <OfficeFacts page="client" id={id} by={by} />

      {/* PR-INTEL: Patronen & relaties — booking patterns + vaste chefs */}
      <BriefingSection
        huidig={{
          arrivalInstructions: client.arrivalInstructions,
          parkingInfo: client.parkingInfo,
          dressCodeDefault: client.dressCodeDefault,
          bringAlong: client.bringAlong,
        }}
        voorstellen={briefingVoorstellen}
        vanKlant={client.shiftArrivalNotes}
        aangepast={aankomstOp && formatDutchDay(aankomstOp, { dateStyle: "long" })}
        opslaan={updateBriefing}
      />

      <KlantPatronenCard patterns={snapshot.patterns} legacy={legacyKlant} />

      {/* PR-INTEL: what the office knows — the six judgment fields (internal-only) */}
      <KlantBreinCard intel={client.intel} saveAction={saveClientIntel} />

      <BasicsForm
        client={client}
        updateBasics={updateBasics}
        invoices={routes.find((route) => route.event === "invoice_sent")}
      />
      <ContactsSection contacts={contacts} routes={routes} save={saveClientContact} remove={removeClientContact} />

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
      <GiveAccessBack record={client} login={portalUser} giveBack={doActivatePortal} />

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
  return (
    <span
      className={`rounded-full px-3 py-1 font-ui text-[10px] font-medium uppercase tracking-wider ${tone}`}
    >
      {formatClientStatus(status)}
    </span>
  );
}
