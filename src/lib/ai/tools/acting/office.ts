/** What the assistant can do about the agenda, once "office" is in AI_ACTS. */
import { agendaUpdate } from "@/lib/ai/tools/acting/agenda-update";
import type { ActingTools } from "@/lib/ai/tools/acting/area";

export const officeTools: ActingTools = { tools: [agendaUpdate], replaces: {} };
