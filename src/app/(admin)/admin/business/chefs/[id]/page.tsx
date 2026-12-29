import { desc, eq } from "drizzle-orm";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { db } from "@/lib/db/client";
import {
  chefSubmissions,
  chefs,
  profileChangeRequests,
  segmentEnum,
  users,
  vakniveauEnum,
} from "@/lib/db/schema";
import {
  listChefDocuments,
  reopenChefDocument,
  requestChefDocumentUpload,
  reviewChefDocument,
  softDeleteChefDocument,
  type DocumentType,
} from "@/lib/domain/chef-documents";
import { hasCheckedId, type REFUSALS } from "@/lib/domain/chef-papers";
import { openedPapers, papersOnScreen, PAYMENT_RIGHT, saveChefPapers } from "@/lib/domain/chef-papers-edit";
import { bookedShifts, PERIOD_PROBLEMS, setChefDays, setPeriods } from "@/lib/domain/chef-availability";
import { changeChef, chefBasics, JUDGEMENT, readChefForm, updateChefBasics } from "@/lib/domain/chef-edit";
import { copyWhatWasTyped, readDossier } from "@/lib/domain/dossier-notes";
import { isImpersonating } from "@/lib/domain/impersonation";
import { originText } from "@/lib/domain/origin-label";
import {
  activatePortalUser,
  disablePortalUser,
  inviteChefToPortal,
  loginHolder,
} from "@/lib/domain/portal-invites";
import {
  getChefFeedbackSummary,
  getChefRecentShifts,
  getChefWorkSummary,
} from "@/lib/domain/chef-history";
import { getChefDailySeries } from "@/lib/domain/metrics-history";
import { buildChefTrends } from "@/lib/domain/chef-trends";
import { countFailedCv, cvKeepsFailing, extractChefProfileFromCv } from "@/lib/ai/read-model/chef-cv-extract";
import { chefPapers, missingFromChef, readinessFor } from "@/lib/ai/read-model/onboarding";
import { getProfileCompleteness } from "@/lib/domain/profile-completeness";
import { computeChefInzetbaarheid } from "@/lib/domain/chef-inzetbaarheid";
import { getChefIntelSnapshot } from "@/lib/domain/intel";
import { latestLegacyNoteLine } from "@/lib/legacy-notes";
import { getLegacyChefProfile } from "@/lib/domain/chef-legacy-profile";
import { KnowledgeNotesCard } from "@/components/admin/KnowledgeNotesCard";
import { getChefReliability } from "@/lib/chef-events";
import {
  createProfileDataRequest,
  listProfileDataRequests,
  settleDataRequests,
} from "@/lib/domain/profile-data-requests";
import { decideChefProfileChange } from "@/lib/domain/chef-profile-changes";
import {
  acceptSuggestion,
  dismissSuggestion,
  listPendingSuggestions,
  writeCvSuggestions,
} from "@/lib/domain/profile-suggestions";
import { getChefAverageForAdmin, submitInternalRating } from "@/lib/domain/ratings";
import { entityAuditTrail } from "@/lib/domain/audit-trail";
import { amsterdamDayKey, formatDutchDateTime, formatDutchDay } from "@/lib/dutch-time";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";
import {
  activatedAnswer,
  answerUrl,
  INVITE_REFUSED,
  PORTAL_ANSWERS,
  shownAnswer,
  type Answer,
} from "@/lib/portal-answers";
import { r2IsConfigured } from "@/lib/r2";
import { DossierNotes } from "@/components/dashboard/DossierNotes";
import { OfficeFacts } from "@/components/dashboard/OfficeFacts";
import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnSecondaryClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { formatChefStatus } from "@/lib/labels";
import { DetailShell } from "@/components/ui/DetailShell";

import { AnswerNote } from "../../AnswerNote";
import { GiveAccessBack } from "../../GiveAccessBack";
import { AvailabilityCard } from "./_components/AvailabilityCard";
import { RatingSummary } from "./_components/RatingSummary";
import { ChangeRequests } from "./_components/ChangeRequests";
import { CvSuggestions } from "./_components/CvSuggestions";
import { BasicsForm } from "./_components/BasicsForm";
import { PortalAccess } from "./_components/PortalAccess";
import { DocumentsSection } from "./_components/DocumentsSection";
import { PapersForm } from "./_components/PapersForm";
import { Chef360 } from "./_components/Chef360";
import { InzetbaarheidCard } from "./_components/InzetbaarheidCard";
import { ChefPatronenCard } from "./_components/ChefPatronenCard";
import { ChefBreinCard } from "./_components/ChefBreinCard";
import { ChefSnapshotCard } from "./_components/ChefSnapshotCard";

export const metadata = { title: "Chef" };

const CHEF_ANSWERS = {
  ...PORTAL_ANSWERS,
  data_no_login: { tone: "refused", text: "De vraag is niet verstuurd: deze chef kan nog niet inloggen. Nodig hem eerst uit." },
  data_nothing: { tone: "refused", text: "Er is niets gevraagd: deze chef hoeft zelf niets aan te vullen." },
  document_approved: { tone: "done", text: "Document goedgekeurd." },
  document_refused: { tone: "attention", text: "Document afgekeurd. De chef krijgt hier geen bericht van. Bel of mail zelf." },
  document_refused_told: { tone: "done", text: "Document afgekeurd. De chef heeft een mail gekregen met de reden." },
  document_reopened: {
    tone: "attention",
    text: "Dit document staat weer op 'Te controleren'. Was het een ID-bewijs? Dan blijft de vervaldatum bij de chef staan tot je het opnieuw goedkeurt.",
  },
  days_blocked: { tone: "done", text: "Opgeslagen: de chef kan deze dagen niet werken." },
  days_freed: { tone: "done", text: "Opgeslagen: deze dagen zijn weer vrijgegeven." },
  days_same: { tone: "attention", text: "Er is niets veranderd: deze dagen stonden al zo." },
  papers_saved: { tone: "done", text: "Papieren en betaalgegevens opgeslagen." },
  papers_same: { tone: "attention", text: "Er is niets veranderd: dit stond er al zo." },
  papers_old_account: {
    tone: "attention",
    text: "Opgeslagen. Let op: er staat nog een betaling klaar naar een rekeningnummer dat hier niet meer staat. Is het bankbestand nog niet bij de bank ingediend? Annuleer dan de batch bij Betalingen en stel een nieuwe samen. Staat het al bij de bank? Annuleer de batch dan niet, en overleg met de bank over deze betaling.",
  },
  cv_read: { tone: "done", text: "Het cv is gelezen. Wat eruit kwam, staat onder 'AI-voorstellen uit CV'." },
  cv_read_nothing: { tone: "attention", text: "Het cv is gelezen. Er stond niets nieuws in voor dit profiel." },
} as const satisfies Record<string, Answer>;

const chefUrl = (id: string, code: keyof typeof CHEF_ANSWERS) =>
  answerUrl(`/admin/business/chefs/${id}`, CHEF_ANSWERS, code);

/** The days somebody filled in, and the shifts that stand on a day off. */
async function daysOf(chefId: string, today: string) {
  const periods = await setPeriods(chefId);
  const blocked = periods.filter((p) => !p.available);
  const bookedWhileBlocked = blocked.length
    ? (await bookedShifts([chefId], today, blocked.at(-1)!.to)).filter(({ startsAt }) => {
        const day = amsterdamDayKey(startsAt);
        return blocked.some((p) => p.from <= day && day <= p.to);
      })
    : [];
  return { periods, bookedWhileBlocked };
}

export default async function ChefDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; err?: string }>;
}) {
  const session = await requirePermission("chefs", "write");
  const { id } = await params;
  const sp = await searchParams;

  const chef = await db.query.chefs.findFirst({ where: eq(chefs.id, id) });
  if (!chef) notFound();
  const by = { userId: session.user.id, rights: await effectivePermissionKeys(session) };
  const today = amsterdamDayKey(new Date());

  // Side by side: every query is a trip to the database, and none here needs the answer of another.
  const [
    dossier,
    rating,
    auditTrail,
    changeRequests,
    cvSuggestions,
    sourceSubmission,
    portalUser,
    takenBy,
    workSummary,
    feedback,
    recentShifts,
    reliability,
    chefSeries,
    snapshot,
    legacyProfile,
    dataRequests,
    documents,
    papersByChef,
    cvFails,
    { periods, bookedWhileBlocked },
  ] = await Promise.all([
    readDossier({ chefId: id }, chef.notes, by.rights),
    // PR-KLANT-5: rating summary (admin always sees full picture).
    getChefAverageForAdmin(id),
    // E1: full per-entity audit trail for this chef.
    entityAuditTrail("chefs", id, 30),
    // PR-CHEF-4 (admin review): chef-submitted profile change requests.
    db
      .select()
      .from(profileChangeRequests)
      .where(eq(profileChangeRequests.chefId, id))
      .orderBy(desc(profileChangeRequests.createdAt))
      .limit(25),
    // CV-AI-1: pending AI profile suggestions (from the chef's CV) for owner review.
    listPendingSuggestions(id),
    // Load originating submission (if any) for "back to inbox" link
    chef.sourceSubmissionId
      ? db.query.chefSubmissions.findFirst({
          where: eq(chefSubmissions.id, chef.sourceSubmissionId),
        })
      : null,
    // Portal-user link (if invited)
    chef.userId ? db.query.users.findFirst({ where: eq(users.id, chef.userId) }) : null,
    sp.err === "login_taken" && chef.email && !chef.userId ? loginHolder(chef.email, by.rights) : null,
    // PR-1.6: Chef 360 read model (hours from FINAL hours only · feedback from
    // real ratings · reliability = raw counts).
    getChefWorkSummary(id),
    getChefFeedbackSummary(id),
    getChefRecentShifts(id, 8),
    getChefReliability(id),
    getChefDailySeries(id, 90), // KPI-2: 90d of snapshot rows → 8-week trends
    getChefIntelSnapshot(id), // PR-INTEL: brein + patterns + decline signals + reactivation
    // De overgezette staat van dienst, als CIJFERS (uit chef_client_history) — niet als
    // tekst in de notities. Zonder dit beweerde "Patronen & relaties" dat er geen
    // werkpatroon was terwijl er honderden uren historie onder stonden.
    getLegacyChefProfile(id),
    // PR-2.1: missing-data request history, for the send-form action.
    listProfileDataRequests(id),
    // Documents (with fresh presigned download URLs)
    listChefDocuments(id),
    chefPapers([id]),
    cvKeepsFailing(id),
    daysOf(id, today),
  ]);
  const pendingChanges = changeRequests.filter((r) => r.status === "pending");
  const decidedChanges = changeRequests.filter((r) => r.status !== "pending");
  if (!snapshot) notFound();
  // KPI-2: pure trend layer over the snapshot rows (sparklines + noise-guarded deltas
  // + honest churn signal). Rendered alongside the point-in-time numbers below.
  const trends = buildChefTrends(chefSeries);

  // PR-2: profile completeness over the structured intake fields.
  const completeness = getProfileCompleteness({
    vakniveau: chef.vakniveau,
    city: chef.city,
    segments: chef.segments,
    yearsExperience: chef.yearsExperience,
    hourlyRateMinCents: chef.hourlyRateMinCents,
    hourlyRateMaxCents: chef.hourlyRateMaxCents,
    email: chef.email,
    phone: chef.phone,
    specialties: chef.specialties,
    languages: chef.languages,
    postcode: chef.postcode,
    transportMode: chef.transportMode,
    preferences: chef.preferences,
  });

  async function doRequestData(formData: FormData) {
    "use server";
    const session = await requirePermission("chefs", "write");
    const fields = String(formData.get("fields") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const channel = String(formData.get("channel") ?? "email") as "email" | "whatsapp" | "phone";
    const res = await createProfileDataRequest({ chefId: id, requestedFields: fields, channel, createdBy: session.user.id });
    if (!res.ok) {
      redirect(chefUrl(id, res.reason === "no_login" ? "data_no_login" : res.reason === "nothing_asked" ? "data_nothing" : "data_not_sent"));
    }
    redirect(chefUrl(id, channel === "email" ? "data_asked" : "data_noted"));
  }

  // PR-KPI: onboarding readiness (payroll/identity data + ID expiry).
  const papers = papersByChef.get(id)!;
  const onboarding = readinessFor(chef, papers.counting);
  const askFor = [
    ...missingFromChef({ missing: onboarding.missingCritical, idWithOffice: papers.idWithOffice }),
    ...completeness.missingCritical,
    ...completeness.missingNiceToHave,
  ];
  const r2Ready = r2IsConfigured();

  // Inzetbaarheid (deployability) verdict — the top-of-page "kan deze chef de vloer
  // op?" answer. Pure re-presentation of the onboarding/completeness/reliability
  // signals already computed above (no extra query).
  const inzetbaarheid = computeChefInzetbaarheid({
    status: chef.status,
    onboardingMissingCritical: onboarding.missingCritical,
    idExpired: onboarding.idExpired,
    idExpiringSoon: onboarding.idExpiringSoon,
    profileScore: completeness.score,
    noShowCount: workSummary.noShowCount,
    churnLevel: trends.churn.level,
  });
  const portalStatus: "none" | "invited" | "active" | "other" = !portalUser
    ? "none"
    : portalUser.status === "active"
      ? "active"
      : portalUser.status === "invited"
        ? "invited"
        : "other";

  /* ---------- document server actions ----------------------- */
  async function uploadRequest(args: {
    chefId: string;
    type: DocumentType;
    filename: string;
    mimeType: string;
    sizeBytes: number;
  }) {
    "use server";
    const session = await requirePermission("chefs", "write");
    return requestChefDocumentUpload({
      ...args,
      uploadedBy: session.user.id,
    });
  }

  async function deleteDocument(formData: FormData) {
    "use server";
    const session = await requirePermission("chefs", "write");
    const documentId = String(formData.get("documentId") ?? "");
    if (!documentId) return;
    const res = await softDeleteChefDocument(documentId, session.user.id);
    redirect(chefUrl(id, res.ok ? "document_deleted" : "document_gone"));
  }

  async function approveDocument(_previous: string | null, formData: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("chefs", "write");
    if (await isImpersonating()) return CHEF_ANSWERS.viewing_as.text;
    const validUntil = String(formData.get("validUntil") ?? "").trim();
    const noEnd = formData.has("noEnd");
    if (noEnd && validUntil) return "Kies een datum of 'Geen einddatum', niet allebei.";
    const res = await reviewChefDocument({
      chefId: id,
      documentId: String(formData.get("documentId") ?? ""),
      actorUserId: session.user.id,
      verdict: { ok: true, validUntil: noEnd ? null : validUntil },
    });
    if (!res.ok) return res.error;
    redirect(chefUrl(id, "document_approved"));
  }

  async function refuseDocument(_previous: string | null, formData: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("chefs", "write");
    if (await isImpersonating()) return CHEF_ANSWERS.viewing_as.text;
    const res = await reviewChefDocument({
      chefId: id,
      documentId: String(formData.get("documentId") ?? ""),
      actorUserId: session.user.id,
      verdict: {
        ok: false,
        why: String(formData.get("why") ?? "") as keyof typeof REFUSALS,
        explanation: String(formData.get("explanation") ?? ""),
      },
    });
    if (!res.ok) return res.error;
    redirect(chefUrl(id, res.told ? "document_refused_told" : "document_refused"));
  }

  async function reopenDocument(_previous: string | null, formData: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("chefs", "write");
    if (await isImpersonating()) return CHEF_ANSWERS.viewing_as.text;
    const documentId = String(formData.get("documentId") ?? "");
    const res = await reopenChefDocument({ chefId: id, documentId, actorUserId: session.user.id });
    if (!res.ok) return res.error;
    redirect(chefUrl(id, "document_reopened"));
  }

  /** Reading by itself stopped after a few tries. Somebody who asks for it gets another one. */
  async function readCvAgain(): Promise<string> {
    "use server";
    const session = await requirePermission("chefs", "write");
    if (await isImpersonating()) return CHEF_ANSWERS.viewing_as.text;
    const extract = await extractChefProfileFromCv(id, { again: true });
    if (!extract.ok) return extract.message;
    const { written } = await writeCvSuggestions(id, extract, session.user.id).catch(async (err: unknown) => {
      // The answer was paid for and is lost, so this was a try too.
      await countFailedCv(id, extract.documentId);
      throw err;
    });
    redirect(chefUrl(id, written > 0 ? "cv_read" : "cv_read_nothing"));
  }

  /* ---------- availability ------------------------------------ */
  async function setDays(_previous: string | null, formData: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("chefs", "write");
    if (await isImpersonating()) return CHEF_ANSWERS.viewing_as.text;
    const from = String(formData.get("from") ?? "").trim();
    const to = String(formData.get("to") ?? "").trim() || from;
    const state = formData.get("state") === "free" ? "free" : "blocked";
    const res = await setChefDays({ chefId: id, from, to, state, source: "office", actorUserId: session.user.id });
    if (!res.ok) return PERIOD_PROBLEMS[res.error];
    if (to < amsterdamDayKey(new Date())) return PERIOD_PROBLEMS.past;
    redirect(chefUrl(id, res.days === 0 ? "days_same" : state === "free" ? "days_freed" : "days_blocked"));
  }

  /* ---------- server actions ----------------------------------- */
  async function doInviteToPortal() {
    "use server";
    const session = await requirePermission("chefs", "write");
    if (await isImpersonating()) redirect(chefUrl(id, "viewing_as"));
    const invited = await inviteChefToPortal(id, session.user.id);
    if (!invited.ok) redirect(chefUrl(id, INVITE_REFUSED[invited.code ?? "gone"]));
    // Account created — but NO email yet (two-step by design). Guide to the activate step.
    redirect(chefUrl(id, invited.alreadyActive ? "already_active" : "invited"));
  }

  async function doActivatePortal() {
    "use server";
    const session = await requirePermission("chefs", "write");
    if (await isImpersonating()) redirect(chefUrl(id, "viewing_as"));
    if (!chef!.userId) redirect(chefUrl(id, "activate_failed"));
    // The same action is behind "Toegang teruggeven". On a page from before the access was withdrawn the button said "Activeer".
    const onlyInvited = portalUser?.status !== "disabled";
    redirect(chefUrl(id, activatedAnswer(await activatePortalUser(chef!.userId, session.user.id, { onlyInvited }))));
  }

  async function doDisablePortal() {
    "use server";
    const session = await requirePermission("chefs", "write");
    if (await isImpersonating()) redirect(chefUrl(id, "viewing_as"));
    if (chef!.userId) await disablePortalUser(chef!.userId, session.user.id);
    redirect(chefUrl(id, "disabled"));
  }

  // One-click: create the portal account AND activate it (+ welcome mail) in a single step,
  // so there's no "invited but can't log in" limbo. Chains the two tested helpers.
  async function doInviteAndActivate() {
    "use server";
    const session = await requirePermission("chefs", "write");
    if (await isImpersonating()) redirect(chefUrl(id, "viewing_as"));
    const invited = await inviteChefToPortal(id, session.user.id);
    if (!invited.ok) redirect(chefUrl(id, INVITE_REFUSED[invited.code ?? "gone"]));
    redirect(chefUrl(id, activatedAnswer(await activatePortalUser(invited.userId, session.user.id, { onlyInvited: true }))));
  }

  /* ---------- server actions ----------------------------------- */
  async function saveChefIntel(formData: FormData) {
    "use server";
    const session = await requirePermission("chefs", "write");
    const { set } = readChefForm(formData, JUDGEMENT);
    const res = await changeChef({ chefId: id, set, editorUserId: session.user.id, action: "chefs.intel_updated" });
    redirect(chefUrl(id, res.ok ? "saved" : "just_changed"));
  }

  // CHEF-15: owner-controlled WhatsApp recipient toggle (chefs cannot opt out).
  async function toggleWhatsapp(formData: FormData) {
    "use server";
    const session = await requirePermission("chefs", "write");
    const whatsappEnabled = String(formData.get("enable") ?? "") === "true";
    const res = await changeChef({ chefId: id, set: { whatsappEnabled }, editorUserId: session.user.id, action: "chefs.whatsapp_toggled" });
    if (!res.ok) redirect(chefUrl(id, "just_changed"));
    redirect(chefUrl(id, whatsappEnabled ? "whatsapp_on" : "whatsapp_off"));
  }

  // C1: owner-defined free labels (internal-only). Comma-separated → de-duped array.
  async function saveOwnerTags(formData: FormData) {
    "use server";
    const session = await requirePermission("chefs", "write");
    const { set } = readChefForm(formData, ["ownerTags"]);
    const res = await changeChef({ chefId: id, set, editorUserId: session.user.id, action: "chefs.owner_tags_updated" });
    redirect(chefUrl(id, res.ok ? "labels_saved" : "just_changed"));
  }

  // D2: the owner's own internal ★ for this chef (not a klant rating; never skews the public ★).
  async function rateChefInternally(formData: FormData) {
    "use server";
    const session = await requirePermission("chefs", "write");
    const stars = Number(formData.get("stars"));
    const comment = String(formData.get("comment") ?? "").trim() || null;
    const res = await submitInternalRating({ chefId: id, createdBy: session.user.id, stars, comment });
    redirect(chefUrl(id, res.ok ? "rated" : "not_rated"));
  }

  const opened = chefBasics(chef);
  async function updateBasics(_previous: string | null, formData: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("chefs", "write");
    const res = await updateChefBasics({ chefId: id, form: formData, opened, editorUserId: session.user.id });
    if (!res.ok) return res.error;
    await copyWhatWasTyped({ chefId: id }, session.user.id);
    redirect(chefUrl(id, "saved"));
  }

  const openedPaper = openedPapers(chef, by.rights);
  async function savePapers(_previous: string | null, formData: FormData): Promise<string> {
    "use server";
    const session = await requirePermission("chefs", "write");
    if (await isImpersonating()) return CHEF_ANSWERS.viewing_as.text;
    const res = await saveChefPapers({
      chefId: id,
      form: formData,
      opened: openedPaper,
      editorUserId: session.user.id,
      rights: await effectivePermissionKeys(session),
    });
    if (!res.ok) return res.error;
    redirect(chefUrl(id, res.oldAccount ? "papers_old_account" : res.changed.length > 0 ? "papers_saved" : "papers_same"));
  }

  /* ---------- PR-CHEF-4 admin review: decide profile change requests ----- */
  async function decideProfileChange(
    formData: FormData,
    decision: "approved" | "rejected",
  ) {
    "use server";
    const session = await requirePermission("chefs", "write");
    const requestId = String(formData.get("requestId") ?? "");
    const decisionNotes =
      String(formData.get("decisionNotes") ?? "").trim() || null;
    if (!requestId) return;

    const res = await decideChefProfileChange({
      requestId,
      decidedBy: session.user.id,
      decision,
      decisionNotes,
      expectChefId: id,
    });
    await settleDataRequests(id);
    redirect(chefUrl(id, res.ok ? `change-${decision}` : res.reason));
  }

  async function approveProfileChange(formData: FormData) {
    "use server";
    await decideProfileChange(formData, "approved");
  }
  async function rejectProfileChange(formData: FormData) {
    "use server";
    await decideProfileChange(formData, "rejected");
  }

  async function acceptCvSuggestion(formData: FormData) {
    "use server";
    const session = await requirePermission("chefs", "write");
    const suggestionId = String(formData.get("suggestionId") ?? "");
    if (!suggestionId) return;
    const res = await acceptSuggestion({
      suggestionId,
      decidedBy: session.user.id,
      actorKind: "owner",
    });
    await settleDataRequests(id);
    redirect(chefUrl(id, `cv-${res.ok ? res.applied : "gone"}`));
  }
  async function dismissCvSuggestion(formData: FormData) {
    "use server";
    const session = await requirePermission("chefs", "write");
    const suggestionId = String(formData.get("suggestionId") ?? "");
    if (!suggestionId) return;
    const res = await dismissSuggestion({ suggestionId, decidedBy: session.user.id });
    redirect(chefUrl(id, res.ok ? "cv-dismissed" : "cv-gone"));
  }

  const cameFrom = originText(chef.origin);
  const papersNow = await papersOnScreen(chef, by.rights);

  /* ---------- view --------------------------------------------- */
  return (
    <DetailShell
      className="mx-auto max-w-3xl"
      backHref="/admin/business/chefs"
      backLabel="Alle chefs"
      eyebrow="Chef-profiel"
      title={chef.fullName}
      actions={<StatusBadge status={chef.status} />}
    >
      {/* Subtitle preserved: DetailShell has no subtitle slot, so the original
          "Toegevoegd … via inbox" line is rendered here, just under the header. */}
      <p className="mt-1 text-xs text-ink-500">
        Toegevoegd{" "}
        {formatDutchDay(chef.joinedAt, { dateStyle: "long" })}
        {sourceSubmission && (
          <>
            {" · "}
            <Link
              href={`/admin/business/inbox/chef/${sourceSubmission.id}`}
              className="text-burgundy underline-offset-4 hover:underline"
            >
              via inbox
            </Link>
          </>
        )}
        {cameFrom ? <> · Kwam binnen via: {cameFrom}</> : null}
      </p>

      <AnswerNote answer={shownAnswer(CHEF_ANSWERS, sp)} more={takenBy ? `Die is van ${takenBy}.` : null} />

      {/* Inzetbaarheid — top-of-page "kan deze chef de vloer op?" verdict + the
          consolidated actions (portal invite/activate, mail, bel, spring-naar-bewerken).
          Answers the operator's #1 question before any editing chrome. */}
      <InzetbaarheidCard
        verdict={inzetbaarheid}
        legacy={legacyProfile}
        rating={workSummary.averageRating}
        ratingCount={workSummary.ratingCount}
        noShowCount={workSummary.noShowCount}
        cancelledCount={workSummary.cancelledCount}
        lastWorkedAt={workSummary.lastWorkedAt}
        upcomingShifts={workSummary.upcomingShifts}
        email={chef.email}
        phone={chef.phone}
        hasPapersForm={!chef.deletedAt}
        portalStatus={portalStatus}
        doInviteAndActivate={doInviteAndActivate}
        doActivatePortal={doActivatePortal}
      />

      <AvailabilityCard periods={periods} booked={bookedWhileBlocked} today={today} setDays={setDays} />

      {/* PR-INTEL-P2: the "voor je belt" glance — composed from the snapshot; falls
          back to the newest oude-systeem notitie so the card never claims ignorance
          about a chef whose notes are filled. */}
      <ChefSnapshotCard snapshot={snapshot} legacyHeadline={latestLegacyNoteLine(chef.notes)} />

      {/* Kennis & notities — what the field says and no note does yet: all of it until the old block
          was copied. Read-first and high on the page (the edit-textarea stays in Bewerken). */}
      <KnowledgeNotesCard notes={dossier.field} editHref="#bewerken" />
      <DossierNotes page="chef" id={id} notes={dossier.notes} />
      <OfficeFacts page="chef" id={id} by={by} />

      {/* PR-INTEL: patterns & relationships — when/what/who-with + earnings. */}
      <ChefPatronenCard patterns={snapshot.patterns} legacy={legacyProfile} />

      {/* PR-INTEL: "Wat kantoor weet" — the editable judgment layer (internal). */}
      <ChefBreinCard intel={chef.intel} saveAction={saveChefIntel} />

      {/* C1: owner-defined free labels (internal-only; filterable in the chef directory). */}
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
        <h2 className="font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy">Eigen labels</h2>
        <p className="mt-1 text-xs text-ink-500">
          Jouw eigen labels voor deze chef (bijv. “VIP-vertrouwd”, “eigen messen”). Komma-gescheiden. Alleen intern — filterbaar op de chef-lijst.
        </p>
        {(chef.ownerTags ?? []).length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-1.5">
            {(chef.ownerTags ?? []).map((t) => (
              <li key={t} className="rounded-full bg-burgundy/10 px-2.5 py-0.5 text-[11px] font-medium text-burgundy">{t}</li>
            ))}
          </ul>
        )}
        <form action={saveOwnerTags} className="mt-3 flex items-center gap-2">
          <input
            name="ownerTags"
            defaultValue={(chef.ownerTags ?? []).join(", ")}
            placeholder="VIP-vertrouwd, eigen messen, snel beschikbaar…"
            className="flex-1 rounded border border-ink-200 bg-white px-3 py-2 text-sm placeholder-ink-400 focus:border-burgundy focus:outline-none"
          />
          <button type="submit" className="rounded-full bg-burgundy px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.14em] text-white hover:bg-burgundy-900">
            Bewaar labels
          </button>
        </form>
      </section>

      {/* PR-1.6: Chef 360 — full track record, moved directly under the verdict so
          opening a chef shows WHO they are first, before the editing chrome. */}
      <Chef360
        chef={chef}
        legacy={legacyProfile}
        onboarding={onboarding}
        idWithOffice={papers.idWithOffice}
        askFor={askFor}
        completeness={completeness}
        dataRequests={dataRequests}
        workSummary={workSummary}
        feedback={feedback}
        recentShifts={recentShifts}
        reliability={reliability}
        trends={trends}
        doRequestData={doRequestData}
      />

      {/* PR-KLANT-5: rating breakdown (internal — admin only) */}
      <RatingSummary rating={rating} />

      {/* D2: the internal beoordeling of the office — separate from the klant ★. */}
      <section className="mt-4 rounded-lg border border-ink-200 bg-white p-5">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy">Mijn beoordeling</h2>
          {rating.internalCount > 0 ? (
            <span className="text-sm text-amber-700">
              ★ {rating.internalAverage?.toFixed(1)} <span className="text-ink-400">({rating.internalCount} van jou)</span>
            </span>
          ) : (
            <span className="text-[11px] text-ink-400">Nog niet door jou beoordeeld</span>
          )}
        </div>
        <p className="mt-1 text-xs text-ink-500">Jouw eigen oordeel over deze chef — los van de klantbeoordeling, telt niet mee in de publieke ★.</p>
        <form action={rateChefInternally} className="mt-3 flex flex-wrap items-center gap-2">
          <select name="stars" defaultValue="5" aria-label="Sterren" className="rounded border border-ink-200 bg-white px-2 py-2 text-sm">
            {[5, 4, 3, 2, 1].map((s) => (
              <option key={s} value={s}>{"★".repeat(s)} ({s})</option>
            ))}
          </select>
          <input name="comment" placeholder="Korte notitie (optioneel)" className="min-w-0 flex-1 rounded border border-ink-200 bg-white px-3 py-2 text-sm placeholder-ink-400 focus:border-burgundy focus:outline-none" />
          <button type="submit" className="rounded-full bg-burgundy px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.14em] text-white hover:bg-burgundy-900">
            Beoordeel
          </button>
        </form>
      </section>

      {/* E1: full per-entity audit trail — everything that happened to this chef. */}
      <section className="mt-4 rounded-lg border border-ink-200 bg-white p-5">
        <h2 className="font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-burgundy">Audit / geschiedenis</h2>
        <p className="mt-1 text-xs text-ink-500">Wie deed wat met deze chef, en wanneer (laatste 30 acties).</p>
        {auditTrail.length === 0 ? (
          <p className="mt-3 text-sm text-ink-400">Nog geen acties vastgelegd.</p>
        ) : (
          <ul className="mt-3 divide-y divide-ink-100">
            {auditTrail.map((e) => (
              <li key={e.id} className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
                <span className="text-ink-800">{e.label}</span>
                <span className="shrink-0 font-ui text-[11px] text-ink-500">
                  {e.who ? `${e.who} · ` : ""}
                  {formatDutchDateTime(e.at, { day: "numeric", month: "short" })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Documents: the list of papers to check links to this spot. */}
      <div id="documenten" className="scroll-mt-6">
        {cvFails ? (
          <section role="status" className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-5 text-sm text-ink-900">
            <p>Dit cv lukt niet. Open het zelf, of vraag om een ander bestand.</p>
            <AnswerForm action={readCvAgain} className="mt-3 grid justify-items-start gap-3">
              <SubmitButton className={btnSecondaryClass}>Probeer opnieuw</SubmitButton>
            </AnswerForm>
          </section>
        ) : null}
        <DocumentsSection
          chef={chef}
          documents={documents}
          approveDocument={approveDocument}
          refuseDocument={refuseDocument}
          reopenDocument={reopenDocument}
          deleteDocument={deleteDocument}
          uploadRequest={uploadRequest}
          r2Ready={r2Ready}
        />
      </div>

      {/* The verdict card and the checklist link to this spot. Fresh after every save: a number that
          was typed never stays on the screen. */}
      {chef.deletedAt ? null : (
        <div id="papieren" className="scroll-mt-6">
          <PapersForm
            key={chef.updatedAt.getTime()}
            papers={papersNow}
            mayPay={by.rights.has(PAYMENT_RIGHT)}
            dateFromCopy={hasCheckedId(documents, today)}
            savePapers={savePapers}
          />
        </div>
      )}

      {/* Bewerken — pushed below the overview; anchor target for the verdict card's
          "Gegevens bewerken ↓" link. */}
      <div id="bewerken" className="scroll-mt-6">
        <BasicsForm
          chef={chef}
          updateBasics={updateBasics}
          VAKNIVEAU_OPTIONS={vakniveauEnum.enumValues}
          SEGMENT_OPTIONS={segmentEnum.enumValues}
        />
      </div>

      {/* PR-CHEF-4 admin review: chef-submitted change requests */}
      <ChangeRequests
        pendingChanges={pendingChanges}
        decidedChanges={decidedChanges}
        approveProfileChange={approveProfileChange}
        rejectProfileChange={rejectProfileChange}
      />

      {/* CHEF-15: owner-controlled WhatsApp recipient toggle (chefs can't opt out). */}
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
              WhatsApp-meldingen
            </h2>
            <p className="mt-1 text-sm text-ink-700">
              {chef.whatsappEnabled
                ? "Deze chef ontvangt WhatsApp-meldingen."
                : "Deze chef ontvangt GEEN WhatsApp-meldingen."}{" "}
              Jij bepaalt dit — de chef kan het zelf niet uitzetten.
            </p>
          </div>
          <form action={toggleWhatsapp} className="shrink-0">
            <input type="hidden" name="enable" value={chef.whatsappEnabled ? "false" : "true"} />
            <button
              className={`rounded-full px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] ${
                chef.whatsappEnabled
                  ? "border border-ink-300 bg-white text-ink-700 hover:bg-bg-gray"
                  : "bg-burgundy text-white hover:bg-burgundy/90"
              }`}
            >
              {chef.whatsappEnabled ? "Uitzetten" : "Aanzetten"}
            </button>
          </form>
        </div>
      </section>

      {/* CV-AI-1: AI-proposed profile enrichments from the chef's CV (owner review) */}
      <CvSuggestions
        suggestions={cvSuggestions}
        acceptCvSuggestion={acceptCvSuggestion}
        dismissCvSuggestion={dismissCvSuggestion}
      />

      {/* Portal access — full controls (the primary invite/activate action is also
          surfaced in the verdict card above). */}
      <PortalAccess
        chef={chef}
        portalUser={portalUser}
        doInviteToPortal={doInviteToPortal}
        doInviteAndActivate={doInviteAndActivate}
        doActivatePortal={doActivatePortal}
        doDisablePortal={doDisablePortal}
      />
      <GiveAccessBack record={chef} login={portalUser} giveBack={doActivatePortal} />
    </DetailShell>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "active"
      ? "bg-emerald-100 text-emerald-700"
      : status === "onboarding"
        ? "bg-amber-100 text-amber-700"
        : status === "paused"
          ? "bg-blue-100 text-blue-700"
          : "bg-bg-gray text-ink-500";
  return (
    <span
      className={`rounded-full px-3 py-1 font-ui text-[10px] font-medium uppercase tracking-wider ${tone}`}
    >
      {formatChefStatus(status)}
    </span>
  );
}
