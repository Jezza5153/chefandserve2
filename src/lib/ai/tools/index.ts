/**
 * The owner assistant's full tool set. Add new tools here; `createRegistry` enforces
 * unique names and `scripts/smoke-ai-tools.mts` validates permission keys + risk tiers.
 */
import { createRegistry, type ToolRegistry } from "@/lib/ai/tools/registry";
import type { AnyTool } from "@/lib/ai/types";

import { businessOverview } from "@/lib/ai/tools/business";
import {
  hoursApprove,
  hoursDetail,
  hoursListAwaitingApproval,
  hoursReject,
  hoursSendReminder,
} from "@/lib/ai/tools/hours";
import { shiftsOpenSoon, insightsLeaderboards, integrationsHealth } from "@/lib/ai/tools/ops";
import { placementsPropose, placementsConfirm, placementsCancel, placementsComplete } from "@/lib/ai/tools/placements";
import { chefsFind, clientsFind, shiftsFind } from "@/lib/ai/tools/directory";
import { emailSend, emailSendToClient, emailSendToChef } from "@/lib/ai/tools/comms";
import { chefsUpdateContact } from "@/lib/ai/tools/chef-update-contact";
import { remindersCreate, remindersList, remindersComplete } from "@/lib/ai/tools/reminders";
import { agendaVandaag, agendaRemember } from "@/lib/ai/tools/agenda";
import { chefsMomenten } from "@/lib/ai/tools/people-moments";
import { invoicingOpen, chefsUitbetalingen, clientsStil } from "@/lib/ai/tools/money";
import { memoryRemember, memoryList, memoryForget } from "@/lib/ai/tools/memory";
import {
  chefsListProfileChanges,
  chefsApproveProfileChange,
  chefsRejectProfileChange,
} from "@/lib/ai/tools/profile-changes";
import { chefsSendAvailabilityReminder, chefsSetAvailability } from "@/lib/ai/tools/availability";
import { chefsCreate, clientsCreate } from "@/lib/ai/tools/add-people";
import { clientsContacts, clientsSaveContact } from "@/lib/ai/tools/client-contacts";
import {
  chefsWorkSummary,
  chefsFeedback,
  chefsTrends,
  chefsProfileCompleteness,
  chefsEnrichFromCv,
  chefsReachability,
  chefsPendingCvSuggestions,
  chefsRequestProfileData,
} from "@/lib/ai/tools/chef-profile";
import { rosterOverview, rosterPublish, rosterAutofill, rosterCopyLastWeek } from "@/lib/ai/tools/roster";
import { clientsHistory, clientsHealth, clientsReachability, clientsShiftTemplates } from "@/lib/ai/tools/clients";
import { clientsLossMaking, invoicingUnbilled, clientsSignoffBacklog, reportsPlatformKpi, chefsAtRisk } from "@/lib/ai/tools/kpi";
import { clientsOverpromise, reportsPlannedVsActual } from "@/lib/ai/tools/overpromise";
import { plannerCockpitTool, shiftsSuggestChefs, shiftsMargin, chefsMatchRequirement } from "@/lib/ai/tools/staffing";
import { contactsTimeline, contactsLog } from "@/lib/ai/tools/contacts";
import { chefsSemanticSearch, clientsSemanticSearch } from "@/lib/ai/tools/semantic";
import { knowledgeSearch } from "@/lib/ai/tools/knowledge";
import { chefsDossier, clientsDossier } from "@/lib/ai/tools/dossier";
import { opsHistory } from "@/lib/ai/tools/legacy-ops";
import { ratesCard } from "@/lib/ai/tools/rates";
import { auditSearch, documentsListForChef, documentsExpiring, documentsToReview, privacyListRequests, emailStatus, payrollRead } from "@/lib/ai/tools/oversight";
import { briefingDaily } from "@/lib/ai/tools/briefing";
import { shiftsDetail, shiftsInterestedChefs } from "@/lib/ai/tools/shift-detail";
import { boardRecent } from "@/lib/ai/tools/board";
import { chefsHistoryAtClient } from "@/lib/ai/tools/chef-client-history";
import { risksScan } from "@/lib/ai/tools/risks";
import { escalationsList } from "@/lib/ai/tools/escalations";
import { intakeList, intakeConvert } from "@/lib/ai/tools/intake";
import { onboardingMissing, onboardingRequestMissing } from "@/lib/ai/tools/onboarding";
import { clientOnboardingMissing } from "@/lib/ai/tools/client-onboarding";
import { demandForecast } from "@/lib/ai/tools/demand";
import { inboundList } from "@/lib/ai/tools/inbound-comms";
import { ratingsTrends } from "@/lib/ai/tools/rating-trends";
import { feedbackReview } from "@/lib/ai/tools/feedback-review";
import { systemHealth, watchdogFindings } from "@/lib/ai/tools/system-tools";
import { inboxesGrantAccess, inboxesList, inboxesRevokeAccess } from "@/lib/ai/tools/inbox-admin";
import { shiftsCreate } from "@/lib/ai/tools/shift-create";
import { shiftsUpdate } from "@/lib/ai/tools/shift-update";
import { chefsAvailability } from "@/lib/ai/tools/chef-availability";
import { clientsShiftRequests, clientsDecideShiftRequest } from "@/lib/ai/tools/client-requests";
import { placementsReply } from "@/lib/ai/tools/placement-reply";
import { reportsBusinessKpi, reportsChefs, reportsClients } from "@/lib/ai/tools/reports";
import { chefsIntelSnapshot, clientsIntelSnapshot, matchIntelLookup } from "@/lib/ai/tools/intel";

export const ALL_TOOLS: AnyTool[] = [
  // read — the eyes
  businessOverview,
  shiftsOpenSoon,
  insightsLeaderboards,
  integrationsHealth,
  hoursListAwaitingApproval,
  hoursDetail,
  chefsFind,
  clientsFind,
  shiftsFind,
  shiftsDetail,
  shiftsInterestedChefs,
  rosterOverview,
  chefsListProfileChanges,
  chefsWorkSummary,
  chefsFeedback,
  chefsTrends,
  chefsProfileCompleteness,
  chefsEnrichFromCv,
  chefsReachability,
  chefsPendingCvSuggestions,
  boardRecent,
  chefsAvailability,
  intakeList,
  onboardingMissing,
  clientOnboardingMissing,
  demandForecast,
  inboundList,
  ratingsTrends,
  feedbackReview,
  watchdogFindings,
  systemHealth,
  inboxesList,
  inboxesGrantAccess,
  inboxesRevokeAccess,
  shiftsCreate,
  shiftsUpdate,
  clientsHistory,
  clientsHealth,
  clientsReachability,
  clientsShiftTemplates,
  clientsLossMaking,
  clientsSignoffBacklog,
  invoicingUnbilled,
  reportsPlatformKpi,
  chefsAtRisk,
  clientsOverpromise,
  reportsPlannedVsActual,
  clientsShiftRequests,
  chefsHistoryAtClient,
  chefsIntelSnapshot,
  clientsIntelSnapshot,
  matchIntelLookup,
  plannerCockpitTool,
  risksScan,
  escalationsList,
  shiftsSuggestChefs,
  chefsMatchRequirement,
  chefsSemanticSearch,
  clientsSemanticSearch,
  shiftsMargin,
  contactsTimeline,
  knowledgeSearch,
  chefsDossier,
  clientsDossier,
  opsHistory,
  ratesCard,
  reportsBusinessKpi,
  reportsChefs,
  reportsClients,
  auditSearch,
  documentsListForChef,
  documentsExpiring,
  documentsToReview,
  clientsContacts,
  privacyListRequests,
  emailStatus,
  payrollRead,
  briefingDaily,
  // act — the hands
  hoursApprove,
  hoursReject,
  hoursSendReminder,
  placementsPropose,
  placementsConfirm,
  placementsCancel,
  placementsComplete,
  placementsReply,
  rosterPublish,
  rosterAutofill,
  rosterCopyLastWeek,
  emailSend,
  emailSendToClient,
  emailSendToChef,
  chefsUpdateContact,
  chefsApproveProfileChange,
  chefsRejectProfileChange,
  chefsSendAvailabilityReminder,
  chefsSetAvailability,
  chefsCreate,
  clientsCreate,
  clientsSaveContact,
  contactsLog,
  clientsDecideShiftRequest,
  chefsRequestProfileData,
  intakeConvert,
  onboardingRequestMissing,
  // personal — Maarten's own to-remember list
  remindersCreate,
  agendaVandaag,
  chefsMomenten,
  invoicingOpen,
  chefsUitbetalingen,
  clientsStil,
  agendaRemember,
  remindersList,
  remindersComplete,
  // personal — what Maarten teaches the assistant to remember
  memoryRemember,
  memoryList,
  memoryForget,
];

export function buildRegistry(): ToolRegistry {
  return createRegistry(ALL_TOOLS);
}

/**
 * Permission-scoped registry (wave B1) — for non-owner roles (planner): only the tools whose
 * permission falls within the requester's effective RBAC set reach the MODEL (cleaner routing,
 * cheaper prompt). Tools with `permission: null` (memory.*) are per-user by design and stay in.
 * The executor's per-tool ceiling remains the hard security wall regardless of this filter.
 */
export function buildScopedRegistry(perms: ReadonlySet<string>): ToolRegistry {
  return createRegistry(
    ALL_TOOLS.filter(
      (t) => !t.permission || perms.has(`${t.permission.resource}.${t.permission.action}`),
    ),
  );
}
