/**
 * The mail around a new lead from the website: one to the office, one to the sender.
 *
 * The lead is stored before this runs, so nothing here throws. A mail that does not leave is
 * written to the error log. When nobody at the office was reached, by mail or in the app, the owners
 * get a message in the app: otherwise the lead waits until somebody happens to open the inbox.
 */
import { and, eq } from "drizzle-orm";
import { createElement } from "react";

import { OwnerMessageEmail } from "@/emails/OwnerMessageEmail";
import { db } from "@/lib/db/client";
import { errorLog, roles, userRoles, users } from "@/lib/db/schema";
import { sendEmail, type SendEmailArgs, type SendEmailResult } from "@/lib/email";
import { NEXT_STEP } from "@/lib/forms/next-steps";
import { createNotificationsFanOut, recordEmailMessage } from "@/lib/integrations";
import { site } from "@/lib/site";

export type Lead = {
  kind: "chef" | "client";
  submissionId: string;
  /** Company or person, as shown to the owner. */
  name: string;
  /** Page or endpoint the lead came in through. */
  source: string;
};

const MAIL_LIMIT_MS = 5_000;

/** The visitor is waiting: a mail service that does not answer counts as one that refuses. */
async function sendInTime(args: SendEmailArgs): Promise<SendEmailResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLate = new Promise<SendEmailResult>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, error: "de maildienst gaf geen antwoord" }), MAIL_LIMIT_MS);
  });
  try {
    return await Promise.race([sendEmail(args), tooLate]);
  } finally {
    clearTimeout(timer);
  }
}

/** No name, address or form text in the log: only which lead it is about. */
async function logMailFailure(lead: Lead, what: string, reason: string, severity: "error" | "warning") {
  try {
    await db.insert(errorLog).values({
      message: `${what} niet verstuurd: ${reason.replace(/\S+@\S+/g, "(adres)")}`,
      severity,
      url: lead.source,
      context: { kind: lead.kind, submissionId: lead.submissionId },
    });
  } catch (e) {
    console.error("[lead-mail] error log failed:", e instanceof Error ? e.message : "unknown");
  }
}

async function tellOwners(lead: Lead) {
  try {
    const owners = await db
      .selectDistinct({ id: users.id })
      .from(users)
      .innerJoin(userRoles, eq(userRoles.userId, users.id))
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(and(eq(roles.key, "owner"), eq(users.status, "active")));
    await createNotificationsFanOut(
      owners.map((o) => o.id),
      {
        type: "lead.mail_failed",
        title: lead.kind === "chef" ? "Nieuwe aanmelding in de inbox" : "Nieuwe aanvraag in de inbox",
        body: `${lead.name}. Hierover ging geen mail naar kantoor. Open het bericht om te reageren.`,
        actionUrl: `/admin/business/inbox/${lead.kind}/${lead.submissionId}`,
        entityType: `${lead.kind}_submission`,
        entityId: lead.submissionId,
      },
    );
  } catch (e) {
    console.error("[lead-mail] owner message failed:", e instanceof Error ? e.message : "unknown");
  }
}

/** True when the mail service took the mail for at least one person. */
export async function mailOfficeAboutLead(args: {
  lead: Lead;
  recipients: () => Promise<string[]>;
  subject: string;
  lines: string[];
  eventKey: string;
  /** Somebody at the office already has a message in the app about this lead: then no second one. */
  toldInApp?: boolean;
}): Promise<boolean> {
  const { lead } = args;
  const what = lead.kind === "chef" ? "Mail over nieuwe chef-aanmelding" : "Mail over nieuwe klant-aanvraag";
  let reached = false;
  try {
    const to = await args.recipients();
    if (to.length > 0) {
      const sent = await sendInTime({
        to,
        subject: args.subject,
        react: createElement("div", null, ...args.lines.map((line) => createElement("p", null, line))),
      });
      if (sent.ok) {
        reached = true;
        await recordEmailMessage({
          providerMessageId: sent.id,
          toEmail: to[0]!, // the others are on record through sendEmail()
          template: "LeadOfficeNotice",
          eventKey: args.eventKey,
          entityType: `${lead.kind}_submission`,
          entityId: lead.submissionId,
        });
      } else {
        await logMailFailure(lead, what, sent.error, "error");
      }
    }
  } catch (e) {
    await logMailFailure(lead, what, e instanceof Error ? e.message : "onbekende fout", "error");
  }
  if (!reached && !args.toldInApp) await tellOwners(lead);
  return reached;
}

/** A client is addressed with "u" and a chef with "je", as on the site. */
const CONFIRMATION = {
  client: {
    subject: "We hebben uw aanvraag ontvangen",
    title: "Uw aanvraag is binnen",
    lines: [
      `Bedankt voor uw aanvraag bij ${site.name}.`,
      `Wat gebeurt er nu? ${NEXT_STEP.client} U hoeft nu niets te doen.`,
      `Haast, of wilt u iets aanvullen? Bel ${site.phoneDisplay} of beantwoord deze mail.`,
      "Heeft u dit formulier niet zelf ingevuld? Dan kunt u deze mail weggooien.",
    ],
  },
  chef: {
    subject: "We hebben je aanmelding ontvangen",
    title: "Je aanmelding is binnen",
    lines: [
      `Bedankt voor je aanmelding bij ${site.name}.`,
      `Wat gebeurt er nu? ${NEXT_STEP.chef} Je hoeft nu niets te doen.`,
      `Haast, of wil je iets aanvullen? Bel ${site.phoneDisplay} of beantwoord deze mail.`,
      "Heb je dit formulier niet zelf ingevuld? Dan kun je deze mail weggooien.",
    ],
  },
} as const;

/**
 * Tells the sender that it arrived and what happens next.
 *
 * The mail repeats nothing from the form, except a first name that looks like one: a mistyped
 * address belongs to somebody else.
 */
export async function confirmLeadToSender(args: {
  lead: Lead;
  email: string | null;
  fullName: string | null;
}): Promise<void> {
  const { lead, email } = args;
  if (!email) return;
  const text = CONFIRMATION[lead.kind];
  const first = args.fullName?.trim().split(/\s+/)[0] ?? "";
  const greeting = /^\p{L}[\p{L}'-]{0,29}$/u.test(first) ? `Hallo ${first},` : "Hallo,";
  try {
    const sent = await sendInTime({
      to: email,
      subject: text.subject,
      replyTo: site.email,
      react: createElement(OwnerMessageEmail, {
        title: text.title,
        body: [greeting, ...text.lines].join("\n\n"),
      }),
    });
    if (!sent.ok) return await logMailFailure(lead, "Bevestiging aan de afzender", sent.error, "warning");
    await recordEmailMessage({
      providerMessageId: sent.id,
      toEmail: email,
      template: "OwnerMessageEmail",
      eventKey: "lead_confirmation",
      entityType: `${lead.kind}_submission`,
      entityId: lead.submissionId,
    });
  } catch (e) {
    await logMailFailure(
      lead,
      "Bevestiging aan de afzender",
      e instanceof Error ? e.message : "onbekende fout",
      "warning",
    );
  }
}
