/**
 * The tools of the office. A new lookup goes in the list here; a new tool that acts goes in the file of
 * its area in `acting/`, and is there when AI_ACTS names that area. `createRegistry` refuses a double
 * name, and tests/unit/ai-tool-definitions.test.ts counts how long the list may get.
 */
import { areasOn, type ActingTools } from "@/lib/ai/tools/acting/area";
import { chefsTools } from "@/lib/ai/tools/acting/chefs";
import { clientsTools } from "@/lib/ai/tools/acting/clients";
import { hoursTools } from "@/lib/ai/tools/acting/hours";
import { moneyTools } from "@/lib/ai/tools/acting/money";
import { officeTools } from "@/lib/ai/tools/acting/office";
import { planningTools } from "@/lib/ai/tools/acting/planning";
import { createRegistry, type ToolRegistry } from "@/lib/ai/tools/registry";
import type { AiArea, AnyTool } from "@/lib/ai/types";

import { businessOverview } from "@/lib/ai/tools/business";
import {
  hoursApprove,
  hoursDetail,
  hoursListAwaitingApproval,
  hoursReject,
  hoursSendReminder,
} from "@/lib/ai/tools/hours";
import { insightsLeaderboards } from "@/lib/ai/tools/ops";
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
import { inboxesList } from "@/lib/ai/tools/inbox-admin";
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
  insightsLeaderboards,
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
  // personal — what somebody has to remember
  remindersCreate,
  agendaVandaag,
  chefsMomenten,
  invoicingOpen,
  chefsUitbetalingen,
  clientsStil,
  agendaRemember,
  remindersList,
  remindersComplete,
  // personal — what the assistant was told to remember
  memoryRemember,
  memoryList,
  memoryForget,
];

export const ACTING: Record<AiArea, ActingTools> = {
  planning: planningTools,
  hours: hoursTools,
  money: moneyTools,
  chefs: chefsTools,
  clients: clientsTools,
  office: officeTools,
};

function toolsWith(areas: readonly AiArea[]): AnyTool[] {
  if (areas.length === 0) return ALL_TOOLS;
  const newer = new Map(areas.flatMap((area) => Object.entries(ACTING[area].replaces)));
  return [...ALL_TOOLS.filter((tool) => !newer.has(tool.name)), ...areas.flatMap((area) => ACTING[area].tools)].map((tool) => ({
    ...tool,
    description: withNewNames(tool.description, newer),
  }));
}

export function buildRegistry(areas: readonly AiArea[] = areasOn()): ToolRegistry {
  return createRegistry(toolsWith(areas));
}

/**
 * For somebody who is not the owner, a planner: only the tools their rights allow, which chooses better
 * and costs less. Tools without a permission are about their own things and stay in. Whatever is on the
 * list, `executeTool` checks the right again.
 */
export function buildScopedRegistry(perms: ReadonlySet<string>, areas: readonly AiArea[] = areasOn()): ToolRegistry {
  const [mine, others] = [[] as AnyTool[], [] as string[]];
  for (const tool of toolsWith(areas)) {
    const { permission } = tool;
    if (!permission || perms.has(`${permission.resource}.${permission.action}`)) mine.push(tool);
    else others.push(tool.name);
  }
  return createRegistry(mine.map((tool) => ({ ...tool, description: withoutNames(tool.description, others) })));
}

/** An older tool is named by the one that came in its place, and once when two of them became one. */
function withNewNames(description: string, newer: ReadonlyMap<string, string>): string {
  const renamed = description.replace(/[a-z_]+\.[a-z_]+/g, (name) => newer.get(name) ?? name);
  if (renamed === description) return description;
  return renamed.replace(/\(([^()]*)\)/g, (_, inside: string) => `(${[...new Set(inside.split(", "))].join(", ")})`);
}

/** "Niet voor stille klanten (clients.stil)" points to another tool. The name goes when that tool is not there. */
function withoutNames(description: string, names: readonly string[]): string {
  return description.replace(/ \(([^()]*)\)/g, (whole, inside: string) => {
    const kept = inside.split(", ").filter((part) => !names.some((name) => part.includes(name)));
    return kept.join(", ") === inside ? whole : kept.length > 0 ? ` (${kept.join(", ")})` : "";
  });
}
