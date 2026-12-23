/** What the assistant can do about the chefs themselves, once "chefs" is in AI_ACTS. */
import type { ActingTools } from "@/lib/ai/tools/acting/area";
import { chefsDecideRequest } from "@/lib/ai/tools/acting/chef-requests";
import { chefsUpdate } from "@/lib/ai/tools/acting/chef-update";

export const chefsTools: ActingTools = {
  tools: [chefsUpdate, chefsDecideRequest],
  replaces: {
    "chefs.update_contact": "chefs.update",
    "chefs.approve_profile_change": "chefs.decide_request",
    "chefs.reject_profile_change": "chefs.decide_request",
  },
};
