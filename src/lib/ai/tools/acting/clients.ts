/** What the assistant can do about clients, and what they ask for, once "clients" is in AI_ACTS. */
import type { ActingTools } from "@/lib/ai/tools/acting/area";
import { clientsUpdate } from "@/lib/ai/tools/acting/client-update";
import { portalInvite } from "@/lib/ai/tools/acting/portal-invite";

export const clientsTools: ActingTools = { tools: [clientsUpdate, portalInvite], replaces: {} };
