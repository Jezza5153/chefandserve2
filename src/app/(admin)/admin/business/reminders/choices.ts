/** What a reminder rule can be, for the form and for the check on what was sent. */
export const REMINDER_TRIGGERS = ["chef_birthday", "id_document_expiry", "certificate_expiry", "chef_inactivity"] as const;
export const REMINDER_CHANNELS = ["email", "in_app", "both"] as const;
export const REMINDER_ROLES: Record<string, string> = {
  owner: "Eigenaar",
  planner: "Planner",
  super_admin: "Beheerder",
};
