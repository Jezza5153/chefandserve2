/**
 * The questions chefs and clients ask most, answered from the same functions as their pages. No model:
 * the start pages show them, and the tools of the assistant use the same sentences.
 *
 * The id comes from the login. An answer is always a sentence, also when there is nothing. It names no
 * day of payment, and does not say why a chef is not coming.
 */
import { and, asc, eq, gt, inArray, ne, sql } from "drizzle-orm";

import { missingItems, neededToWork } from "@/lib/domain/missing-items";
import { chefOnboardingStatus, missingFromChef } from "@/lib/ai/read-model/onboarding";
import { clientShiftStatus } from "@/lib/client-shift-labels";
import { db } from "@/lib/db/client";
import { chefInvoiceItems, chefInvoices, chefs, clients, placements, shifts } from "@/lib/db/schema";
import { getChefPaymentStatus, totalOf, type PaymentStage } from "@/lib/domain/chef-payments";
import { chefToday, clientAddress, NO_ADDRESS_YET, shiftAddress } from "@/lib/domain/chef-today";
import { clientPlacements, hoursToSign, isAgreed, type ClientPlacement } from "@/lib/domain/client-shifts";
import { getProfileCompleteness } from "@/lib/domain/profile-completeness";
import { formatDutchDay, formatDutchTime } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { formatEuro } from "@/lib/hours-labels";
import { getDict } from "@/lib/i18n/get-dict";
import { fill, INTL_TAG, type Locale } from "@/lib/i18n/locales";
import { formatShiftRole } from "@/lib/labels";

export type PortalAnswer = {
  question: string;
  /** Whole sentences. */
  lines: string[];
  /** The page where you do something about it. */
  link: { href: string; label: string };
};

export async function chefAnswers(who: { chefId: string; now: Date; locale: Locale }): Promise<PortalAnswer[]> {
  return Promise.all([whereAnswer(who), moneyAnswer(who), missingAnswer(who)]);
}

export async function clientAnswers(who: { clientId: string; now: Date }): Promise<PortalAnswer[]> {
  return Promise.all([whoAnswer(who), toSignAnswer(who)]);
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const longDay = (at: Date, locale: Locale = "nl") =>
  capital(formatDutchDay(at, { weekday: "long", day: "numeric", month: "long" }, INTL_TAG[locale]));
const counted = (words: { one: string; many: string }, n: number) => fill(n === 1 ? words.one : words.many, { n });

/* ---------- a chef ---------- */

/** What is left of today, else the first shift after it. */
async function whereAnswer({ chefId, now, locale }: { chefId: string; now: Date; locale: Locale }): Promise<PortalAnswer> {
  const { questions, today } = getDict(locale);
  const t = questions.where;
  const left = (await chefToday(chefId, now)).filter(({ s }) => s.endsAt > now);
  const coming = left.length > 0 ? left : await nextShift(chefId, now);
  if (coming.length === 0) {
    return { question: t.question, lines: [t.none], link: { href: "/chef/availability", label: t.toAvailability } };
  }
  const lines = coming.map(({ p, s, clientName, address }) => {
    const words = { day: longDay(s.startsAt, locale), start: formatDutchTime(s.startsAt), end: formatDutchTime(s.endsAt), client: clientName };
    // Only the town is known: the sentence says so in the language of the chef.
    const town = address?.endsWith(NO_ADDRESS_YET) ? address.slice(0, -NO_ADDRESS_YET.length).replace(/, $/, "") : null;
    return [
      address && !town
        ? fill(t.shift, { ...words, address })
        : fill(t.shiftNoAddress, { ...words, client: town ? `${clientName}, ${town}` : clientName }),
      p.status === "confirmed" ? t.confirmed : today.notConfirmed,
    ].join(" ");
  });
  const link =
    coming.length === 1
      ? { href: `/chef/shifts/${coming[0]!.p.id}`, label: t.toShift }
      : { href: "/chef/shifts", label: t.toShifts };
  return { question: t.question, lines, link };
}

async function nextShift(chefId: string, now: Date) {
  const rows = await db
    .select({ p: placements, s: shifts, clientName: clients.companyName, at: clientAddress })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .where(and(eq(placements.chefId, chefId), inArray(placements.status, ["accepted", "confirmed"]), gt(shifts.startsAt, now)))
    .orderBy(asc(shifts.startsAt), asc(placements.id))
    .limit(1);
  return rows.map(({ at, ...row }) => ({ ...row, address: shiftAddress(row.s, at) }));
}

export async function moneyAnswer({ chefId, locale }: { chefId: string; locale: Locale }): Promise<PortalAnswer> {
  const { questions, payments } = getDict(locale);
  const t = questions.money;
  const [{ buckets, toReceive }, [chef], invoices] = await Promise.all([
    getChefPaymentStatus(chefId),
    db.select({ employmentType: chefs.employmentType }).from(chefs).where(eq(chefs.id, chefId)).limit(1),
    // Not the stage "invoiced": that also holds what is on an invoice that was paid.
    db
      .select({ status: chefInvoices.status, cents: sql<number>`coalesce(sum(${chefInvoiceItems.amountCents}), 0)`.mapWith(Number) })
      .from(chefInvoices)
      .leftJoin(chefInvoiceItems, eq(chefInvoiceItems.chefInvoiceId, chefInvoices.id))
      .where(and(eq(chefInvoices.chefId, chefId), inArray(chefInvoices.status, ["submitted", "approved"])))
      .groupBy(chefInvoices.status),
  ]);
  const paidBy = chef?.employmentType ?? "payroll";
  const countOf = (stage: PaymentStage) => buckets.find((b) => b.stage === stage)?.count ?? 0;
  const inCheck = totalOf(buckets, "awaiting_client", "awaiting_office");
  const onInvoiceCents = invoices.find((i) => i.status === "approved")?.cents ?? 0;
  const lines: string[] = [];

  if (toReceive.amountCents < 0) lines.push(payments.tooMuch);
  else if (toReceive.amountCents > 0) {
    const amount = formatEuro(toReceive.amountCents);
    // Which hours an invoice is for is only known once the office approved it.
    const sent = invoices.some((i) => i.status === "submitted") ? `${t.invoiceSent} ` : "";
    lines.push(
      paidBy === "payroll"
        ? fill(t.payroll, { amount })
        : `${fill(t.approved, { amount })} ${payments.step[paidBy]} ${sent}${t.officeKnows}`,
    );
    if (toReceive.unknown > 0) lines.push(counted(payments.unknown, toReceive.unknown));
  } else if (toReceive.unknown > 0) lines.push(t.noRate);
  if (onInvoiceCents > 0) lines.push(fill(t.onInvoice, { amount: formatEuro(onInvoiceCents) }));
  if (inCheck.amountCents > 0) {
    lines.push(fill(t.inCheck, { amount: formatEuro(inCheck.amountCents) }));
    if (inCheck.unknown > 0) lines.push(counted(payments.unknown, inCheck.unknown));
  } else if (inCheck.unknown > 0) lines.push(t.inCheckNoRate);
  const [toSend, sentBack] = [countOf("to_submit"), countOf("rejected")];
  if (toSend > 0) lines.push(counted(t.toSend, toSend));
  if (sentBack > 0) lines.push(counted(t.sentBack, sentBack));
  if (lines.length === 0) lines.push(toReceive.earlier ? t.earlier : t.none);

  const link =
    toSend + sentBack > 0
      ? { href: "/chef/hours", label: t.toHours }
      : toReceive.amountCents > 0 && paidBy !== "payroll"
        ? { href: "/chef/facturen", label: t.toInvoices }
        : { href: "/chef/earnings", label: t.toMoney };
  return { question: t.question, lines, link };
}

/** What `/chef/profile/compleet` shows as missing: kinds of data, never a value. Null without that chef. */
export async function missingOfChef(chefId: string, locale: Locale) {
  const t = getDict(locale);
  const [chef, status] = await Promise.all([
    db.query.chefs.findFirst({ where: eq(chefs.id, chefId) }),
    chefOnboardingStatus(chefId),
  ]);
  if (!chef || !status) return null;
  return {
    chef,
    status,
    needed: neededToWork(missingFromChef(status), chef.onboardingStatus, t),
    profile: await missingItems(getProfileCompleteness(chef), chef, t),
  };
}

export async function missingAnswer({ chefId, locale }: { chefId: string; locale: Locale }): Promise<PortalAnswer> {
  const { questions, completeness } = getDict(locale);
  const t = questions.missing;
  const found = await missingOfChef(chefId, locale);
  if (!found) throw new Error("No chef with this id");
  const { chef, status, needed, profile } = found;
  const { cta } = completeness;
  const own = profile.pages.filter((page) => page.href !== "/chef/onboarding").flatMap((page) => page.labels);
  const office = [...needed.office, ...profile.office];
  const sentIn = chef.onboardingStatus === "submitted";
  const lines: string[] = [];

  if (!sentIn) lines.push(needed.page ? fill(t.onboarding, { list: needed.page.labels.join(", ") }) : t.notSentIn);
  else if (needed.page) lines.push(t.idCopy);
  if (status.idExpired) lines.push(completeness.idExpired);
  else if (status.idExpiringSoon) lines.push(completeness.idExpiring);
  if (own.length > 0) lines.push(fill(t.profile, { list: own.join(", ") }));
  if (profile.waiting.length > 0) lines.push(`${profile.waiting.join(", ")}${completeness.waitingPost}`);
  if (office.length > 0) lines.push(fill(t.office, { list: office.join(", ") }));
  if (status.idWithOffice) lines.push(completeness.idWithOffice);
  if (lines.length === 0) lines.push(t.none);

  const link = !sentIn
    ? { href: "/chef/onboarding", label: cta.onboarding }
    : needed.page || status.idExpired || status.idExpiringSoon
      ? { href: "/chef/documenten", label: cta.documents }
      : own.length > 0
        ? { href: "/chef/profile/compleet", label: t.toComplete }
        : { href: "/chef/profile", label: t.toProfile };
  return { question: t.question, lines, link };
}

/* ---------- a client ---------- */

const names = (rows: { chefName: string }[]) =>
  new Intl.ListFormat("nl-NL").format(rows.map((r) => r.chefName).sort((a, b) => a.localeCompare(b, "nl")));

/** Who comes to a shift and whether it is full. As long as nobody is confirmed: the words of the page of that shift. */
export function whoComes(
  shift: { status: string; headcount: number },
  rows: Pick<ClientPlacement, "chefName" | "status" | "hoursStatus">[],
): string {
  const coming = rows.filter(isAgreed);
  if (coming.length === 0) {
    const { humanStatus, nextStep } = clientShiftStatus(shift.status, rows).label;
    return `${humanStatus}. ${nextStep}`;
  }
  if (coming.length >= shift.headcount) return `${names(coming)} ${coming.length === 1 ? "komt" : "komen"}. Het is rond.`;
  const saidYes = rows.filter((r) => r.status === "accepted");
  const open = shift.headcount - coming.length - saidYes.length;
  return [
    `${coming.length} van ${shift.headcount} bevestigd: ${names(coming)}.`,
    saidYes.length > 0 ? `${names(saidYes)} ${saidYes.length === 1 ? "heeft" : "hebben"} toegezegd, dat bevestigen wij nog.` : "",
    open > 0 ? `Wij zoeken er nog ${open}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

const SHOWN = 3;

async function whoAnswer({ clientId, now }: { clientId: string; now: Date }): Promise<PortalAnswer> {
  const question = "Wie komt er en is het rond?";
  const coming = await db
    .select({
      id: shifts.id,
      status: shifts.status,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      role: shifts.roleNeeded,
      headcount: shifts.headcount,
    })
    .from(shifts)
    .where(and(eq(shifts.clientId, clientId), ne(shifts.status, "cancelled"), gt(shifts.endsAt, now)))
    .orderBy(asc(shifts.startsAt), asc(shifts.id))
    .limit(SHOWN + 1);
  if (coming.length === 0) {
    return {
      question,
      lines: ["Er staat nu geen dienst voor je gepland. Heb je iemand nodig? Vraag een dienst aan."],
      link: { href: "/client/request", label: "Dienst aanvragen" },
    };
  }
  const shown = coming.slice(0, SHOWN);
  const rows = await clientPlacements(shown.map((s) => s.id));
  const lines = shown.map((s) => {
    const when = `${longDay(s.startsAt)}, ${formatDutchTime(s.startsAt)} tot ${formatDutchTime(s.endsAt)}`;
    return `${when} (${formatShiftRole(s.role)}): ${whoComes(s, rows.get(s.id) ?? [])}`;
  });
  if (coming.length > SHOWN) lines.push("Daarna staan er nog meer diensten.");
  const link =
    coming.length === 1
      ? { href: `/client/shifts/${coming[0]!.id}`, label: "Bekijk deze dienst" }
      : { href: "/client/shifts", label: "Bekijk al je diensten" };
  return { question, lines, link };
}

async function toSignAnswer({ clientId }: { clientId: string }): Promise<PortalAnswer> {
  const question = "Welke uren moet ik nog tekenen?";
  const [oldest, ...more] = await hoursToSign(clientId);
  if (!oldest) {
    return {
      question,
      lines: ["Er wachten nu geen uren op je akkoord. Heeft een chef uren verstuurd, dan krijg je bericht."],
      link: { href: "/client/shifts", label: "Bekijk al je diensten" },
    };
  }
  const day = formatDutchDay(oldest.shiftStart, { day: "numeric", month: "long" });
  return {
    question,
    lines: [
      more.length === 0
        ? `1 uurbriefje wacht op je akkoord: ${oldest.chefName}, ${day}.`
        : `${more.length + 1} uurbriefjes wachten op je akkoord, het oudste van ${day}.`,
    ],
    link: {
      // The page with all of them is not there for everybody yet.
      href: env.CLIENT_PORTAL_NEW_ENABLED === "true" ? "/client/hours" : `/client/shifts/${oldest.shiftId}/hours`,
      label: "Uren tekenen",
    },
  };
}
