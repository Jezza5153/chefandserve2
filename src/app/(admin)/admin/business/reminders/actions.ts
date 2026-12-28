"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { recordAuditFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { reminderRules } from "@/lib/db/schema";
import { isValidEmail } from "@/lib/forms/validation";
import { requirePermission } from "@/lib/permissions";
import { answerUrl } from "@/lib/portal-answers";
import { typedFields } from "@/lib/typed-fields";

import { REMINDER_ANSWERS } from "../answers";
import { REMINDER_CHANNELS, REMINDER_ROLES, REMINDER_TRIGGERS } from "./choices";

const PATH = "/admin/business/reminders";
const back = (code: keyof typeof REMINDER_ANSWERS): never => redirect(answerUrl(PATH, REMINDER_ANSWERS, code));

async function gate() {
  return requirePermission("reminders", "write", "/admin/business");
}

type TypedRule = Pick<
  typeof reminderRules.$inferInsert,
  | "name"
  | "triggerType"
  | "leadDays"
  | "channel"
  | "recipients"
  | "recipientRoles"
  | "notifySubjectChef"
  | "enabled"
  | "params"
>;

function readForm(form: FormData): { rule: TypedRule; problem: null } | { rule: null; problem: string } {
  const typed = typedFields(form);
  const name = typed.required("name", "Naam");
  const triggerType = typed.choice("triggerType", "Trigger", REMINDER_TRIGGERS, true);
  const leadDays = typed.whole("leadDays", "Dagen vooraf", 0, 365);
  const channel = typed.choice("channel", "Kanaal", REMINDER_CHANNELS, true);
  const quietDays = typed.whole("thresholdDays", "Inactief na (dagen)", 0, 365);
  const recipients = [...new Set(typed.text("recipients").toLowerCase().split(/[,;\s]+/).filter(Boolean))];
  const wrong = recipients.filter((email) => !isValidEmail(email));
  if (wrong.length > 0) typed.refuse("Ontvangers", `dit klopt niet: ${wrong.join(", ")}. Zet een komma tussen de e-mailadressen.`);
  const recipientRoles = form.getAll("recipientRoles").map(String).filter((role) => role in REMINDER_ROLES);
  const notifySubjectChef = form.get("notifySubjectChef") === "on";
  if (recipients.length + recipientRoles.length === 0 && !notifySubjectChef) {
    typed.refuse("Ontvangers", "kies minstens één ontvanger: een e-mailadres, een rol of de chef zelf.");
  }
  const problem = typed.problem();
  if (problem || !triggerType || !channel) return { rule: null, problem: problem ?? "Kies een trigger en een kanaal." };
  return {
    problem: null,
    rule: {
      name,
      triggerType,
      leadDays: leadDays ?? 0,
      channel,
      recipients,
      recipientRoles,
      notifySubjectChef,
      enabled: form.get("enabled") === "on",
      params: triggerType === "chef_inactivity" && quietDays ? { thresholdDays: quietDays } : {},
    },
  };
}

export async function createRule(_previous: string | null, form: FormData): Promise<string> {
  const session = await gate();
  const { rule, problem } = readForm(form);
  if (!rule) return problem;

  const [created] = await db
    .insert(reminderRules)
    .values({ ...rule, createdBy: session.user.id, updatedBy: session.user.id })
    .returning({ id: reminderRules.id });
  await recordAuditFromRequest({
    userId: session.user.id,
    action: "reminder_rule.created",
    resource: "reminder_rules",
    resourceId: created!.id,
    after: { name: rule.name, trigger: rule.triggerType },
  });
  revalidatePath(PATH);
  return back("created");
}

export async function updateRule(id: string, _previous: string | null, form: FormData): Promise<string> {
  const session = await gate();
  const { rule, problem } = readForm(form);
  if (!rule) return problem;

  const [saved] = await db
    .update(reminderRules)
    .set({ ...rule, updatedBy: session.user.id, updatedAt: new Date() })
    .where(eq(reminderRules.id, id))
    .returning({ id: reminderRules.id });
  if (!saved) return REMINDER_ANSWERS.gone.text;
  await recordAuditFromRequest({
    userId: session.user.id,
    action: "reminder_rule.updated",
    resource: "reminder_rules",
    resourceId: id,
    after: { name: rule.name, enabled: rule.enabled },
  });
  revalidatePath(PATH);
  return back("updated");
}

/** `on` is what the button on the screen said, so a second click changes nothing. */
export async function switchRule(id: string, on: boolean) {
  const session = await gate();
  const [rule] = await db
    .update(reminderRules)
    .set({ enabled: on, updatedBy: session.user.id, updatedAt: new Date() })
    .where(eq(reminderRules.id, id))
    .returning({ id: reminderRules.id });
  if (!rule) back("gone");
  await recordAuditFromRequest({
    userId: session.user.id,
    action: "reminder_rule.toggled",
    resource: "reminder_rules",
    resourceId: id,
    after: { enabled: on },
  });
  revalidatePath(PATH);
  back(on ? "switched-on" : "switched-off");
}

export async function deleteRule(id: string) {
  const session = await gate();
  const [rule] = await db.delete(reminderRules).where(eq(reminderRules.id, id)).returning({ name: reminderRules.name });
  if (!rule) back("gone");
  await recordAuditFromRequest({
    userId: session.user.id,
    action: "reminder_rule.deleted",
    resource: "reminder_rules",
    resourceId: id,
    before: { name: rule!.name },
  });
  revalidatePath(PATH);
  back("deleted");
}
