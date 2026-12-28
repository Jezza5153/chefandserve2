/**
 * Hours labels — PR-CHEF-1.
 *
 * THE ONE place that maps backend shift_hours statuses to human Dutch labels.
 * Every chef/klant/admin UI imports from here; nothing else stringifies a
 * raw status. UX rule: "no raw backend statuses in UI".
 *
 * Also exposes timelineDots() + nextActor() + humanNextAction() so the
 * trust-timeline component is fully data-driven.
 */

import type { ShiftHours } from "@/lib/db/schema";
import { formatDutchDay } from "@/lib/dutch-time";

export type HoursStatus = ShiftHours["status"];

/** Who reads the screen. */
export type Viewer = "chef" | "klant" | "admin";

/** Where the words for the office say nothing to somebody else, or say it about them. */
const FOR_VIEWER: Partial<Record<Viewer, Partial<Record<HoursStatus, string>>>> = {
  chef: { submitted: "Wacht op de klant", exported: "Doorgezet voor uitbetaling" },
  klant: {
    submitted: "Wacht op je akkoord",
    client_signed: "Door jou akkoord",
    client_rejected: "Door jou teruggegeven",
    exported: "Afgerond",
  },
};

/**
 * Map status → Dutch user-facing label. Used as a pill + as inline copy. Without a viewer these
 * are the words of the office.
 */
export function humanStatus(status: HoursStatus, viewer: Viewer = "admin"): string {
  const own = FOR_VIEWER[viewer]?.[status];
  if (own) return own;
  switch (status) {
    case "draft":
      return "Concept";
    case "submitted":
      return "Wacht op klant";
    case "client_signed":
      return "Door klant akkoord";
    case "client_rejected":
      return "Afgekeurd door klant";
    case "admin_approved":
      return "Goedgekeurd voor uitbetaling";
    case "admin_rejected":
      return "Teruggezet door Chef & Serve";
    case "exported":
      return "Geëxporteerd naar payroll";
    case "void":
      return "Vervallen";
  }
}

/** Pill background tone — used by HumanStatusBadge.tsx. */
export function statusTone(status: HoursStatus): "amber" | "green" | "burgundy" | "blue" | "gray" {
  switch (status) {
    case "draft":
      return "gray";
    case "submitted":
      return "amber";
    case "client_signed":
      return "blue";
    case "client_rejected":
      return "burgundy";
    case "admin_approved":
      return "green";
    case "admin_rejected":
      return "burgundy";
    case "exported":
      return "green";
    case "void":
      return "gray";
  }
}

/**
 * Who is the chain currently waiting on?
 * - 'chef'  — needs chef action (draft to submit, or rejected to fix)
 * - 'klant' — needs klant action (submitted, awaiting sign)
 * - 'admin' — needs admin action (client_signed, awaiting approval)
 * - 'none'  — chain is done (approved/exported/void)
 */
export type NextActor = "chef" | "klant" | "admin" | "none";

export function nextActor(status: HoursStatus): NextActor {
  switch (status) {
    case "draft":
    case "client_rejected":
    case "admin_rejected":
      return "chef";
    case "submitted":
      return "klant";
    case "client_signed":
      return "admin";
    case "admin_approved":
    case "exported":
    case "void":
      return "none";
  }
}

const EITHER_WAY = "Werk je als zzp'er? Stuur dan je factuur. Anders gaan je uren mee met de loonrun.";

/**
 * What a chef does after the hours are approved. Same split as the payroll batch: `zzp` sends an
 * invoice, `both` differs per shift, everyone else goes along in payroll.
 */
export function chefPaymentStep(employmentType: "payroll" | "zzp" | "both" | null): { subject: string; next: string } {
  if (employmentType === "zzp") {
    return { subject: "Uren goedgekeurd: stuur je factuur", next: "Stuur ons je factuur voor deze uren. Dat kan in het portaal, bij Facturen." };
  }
  if (employmentType === "both") return { subject: "Uren goedgekeurd", next: EITHER_WAY };
  return { subject: "Uren goedgekeurd — wordt uitbetaald", next: "Je uren gaan mee met de volgende loonrun." };
}

/**
 * Per-viewer "wat moet ik nu doen?" line. The viewer's role contextualizes
 * the message so /chef shows action-for-chef, /client shows action-for-klant, etc.
 */
export function humanNextAction(status: HoursStatus, viewer: Viewer): string {
  const actor = nextActor(status);
  if (actor === "none") {
    if (status === "admin_approved" || status === "exported") {
      if (viewer === "chef") return `Goedgekeurd. ${EITHER_WAY}`;
      if (viewer === "klant") return "Goedgekeurd. Je hoeft niets meer te doen.";
      return status === "exported" ? "Verwerkt in payroll." : "Goedgekeurd. Klaar voor payroll en factuur.";
    }
    return "Vervallen.";
  }
  // Viewer == actor → "actie voor jou"
  if (viewer === actor) {
    if (actor === "chef") {
      return status === "client_rejected"
        ? "De klant heeft je uren teruggegeven — pas aan en dien opnieuw in."
        : status === "admin_rejected"
          ? "Chef & Serve heeft je uren teruggezet — pas aan en dien opnieuw in."
          : "Vul je uren in en dien in.";
    }
    if (actor === "klant") {
      return "Controleer en geef akkoord (of niet).";
    }
    return "Controleer en keur goed.";
  }
  // Viewer waits on someone else. The office reads next to it who it is, so it hears what is still to come.
  if (viewer === "admin") {
    if (status === "submitted") return "De klant heeft nog niet getekend.";
    if (status === "draft") return "De chef heeft de uren nog niet ingediend.";
    return `${status === "client_rejected" ? "De klant" : "Chef & Serve"} gaf de uren terug. De chef past ze aan.`;
  }
  if (actor === "chef") return "Wacht op de chef.";
  if (actor === "klant") return "Wacht op de klant.";
  return "Wacht op Chef & Serve.";
}

/** Why hours could not be approved. */
export type ApprovalRefusal =
  | "no_rate"
  | "deviates"
  | "chef_note"
  | "client_note"
  /** The client did not sign, and nobody wrote why it is right. */
  | "no_reason"
  | "stale"
  | "failed";

/** The reason as a sentence for the office, with what to do about it. */
export function approvalRefusedText(reason: ApprovalRefusal): string {
  switch (reason) {
    case "no_rate":
      return "Er ontbreekt een tarief (chef of klant). Vul het op het uurbriefje in bij ‘Uren corrigeren’ en keur daarna goed.";
    case "deviates":
      return "Het begin of het einde ligt meer dan 30 minuten naast de planning, of de pauze is langer dan een uur. Open het uurbriefje en controleer de tijden.";
    case "chef_note":
      return "De chef heeft er een opmerking bij gezet. Open het uurbriefje en lees die eerst.";
    case "client_note":
      return "De klant heeft er een opmerking bij gezet. Open het uurbriefje en lees die eerst.";
    case "no_reason":
      return "Schrijf in minstens 5 tekens waarom deze uren goed zijn zonder handtekening van de klant.";
    case "stale":
      return "De status is intussen veranderd. Kijk eerst hoe de uren er nu voor staan.";
    case "failed":
      return "Er ging iets mis. Open het uurbriefje om te zien of het goedgekeurd is.";
  }
}

/**
 * Five-dot timeline state used by TrustTimeline.tsx.
 *
 * Steps: Chef · Klant · Chef&Serve · Payroll · Uitbetaling
 * Each step has a state: done | current | future | rejected
 */
export type TimelineState = "done" | "current" | "future" | "rejected";
export type TimelineStep = {
  key: "chef_submit" | "client_sign" | "admin_approve" | "exported" | "paid";
  label: string;
  state: TimelineState;
  /** When it happened (or null if not yet). */
  at: Date | null;
};

export function timelineDots(row: {
  status: HoursStatus;
  submittedAt: Date | null;
  clientSignedAt: Date | null;
  clientRejectedAt: Date | null;
  adminApprovedAt: Date | null;
  adminRejectedAt: Date | null;
  payingitExportedAt: Date | null;
}): TimelineStep[] {
  const s = row.status;
  return [
    {
      key: "chef_submit",
      label: "Ingevuld door chef",
      state:
        s === "draft"
          ? "current"
          : ["client_rejected", "admin_rejected"].includes(s)
            ? "rejected"
            : "done",
      at: row.submittedAt,
    },
    {
      key: "client_sign",
      label: "Akkoord klant",
      state:
        s === "submitted"
          ? "current"
          : s === "client_rejected"
            ? "rejected"
            : ["draft"].includes(s)
              ? "future"
              : "done",
      at: row.clientSignedAt ?? row.clientRejectedAt,
    },
    {
      key: "admin_approve",
      label: "Goedkeuring Chef & Serve",
      state:
        s === "client_signed"
          ? "current"
          : s === "admin_rejected"
            ? "rejected"
            : ["admin_approved", "exported"].includes(s)
              ? "done"
              : "future",
      at: row.adminApprovedAt ?? row.adminRejectedAt,
    },
    {
      key: "exported",
      label: "Uitbetaling klaarzetten",
      state:
        s === "admin_approved"
          ? "current"
          : s === "exported"
            ? "done"
            : "future",
      at: row.payingitExportedAt,
    },
    {
      key: "paid",
      label: "Uitbetaald",
      state: s === "exported" ? "current" : "future",
      at: null,
    },
  ];
}

/** Worked-minutes → "5 uur 45 min" */
export function formatWorkedMinutes(workedMinutes: number): string {
  const h = Math.floor(workedMinutes / 60);
  const m = workedMinutes % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} uur`;
  return `${h} uur ${m} min`;
}

/** "dinsdag 10 maart": the day a shift starts in the Netherlands. For mails. */
export function formatShiftDay(startsAt: Date | string): string {
  return formatDutchDay(startsAt, { weekday: "long", day: "numeric", month: "long" });
}

/** Cents → "€230,00" (NL formatting). */
export function formatEuro(cents: number): string {
  return new Intl.NumberFormat("nl-NL", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: 2,
  }).format(cents / 100);
}

/**
 * Hours × rate, in cents. Whole numbers up to the one division at the end, so half a cent is exactly
 * half a cent, and goes up. In SQL this is `round(minutes::numeric * rate / 60)`: minutes / 60 first is
 * no exact number, and then half a cent can go down. As an integer minutes * rate can be too large.
 */
export function computeChefAmountCents(
  workedMinutes: number,
  chefRateCents: number,
): number {
  return Math.round((workedMinutes * chefRateCents) / 60);
}

/**
 * Hours × rate for hours that may stand on an invoice or in a batch already: `writtenCents`, without
 * the surcharge, or null when they do not. Half a cent went down on some of those, and what was billed
 * or paid keeps its amount. Any other difference has nothing to do with rounding: then it is not used.
 */
export function hoursCentsAsWritten(workedMinutes: number, rateCents: number, writtenCents: number | null): number {
  const cents = computeChefAmountCents(workedMinutes, rateCents);
  const halfACent = (workedMinutes * rateCents) % 60 === 30;
  return halfACent && writtenCents === cents - 1 ? writtenCents : cents;
}
