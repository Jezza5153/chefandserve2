/**
 * Client shift labels — PR-KLANT-0.
 *
 * THE single source of klant-facing status copy. Maps backend statuses
 * (placement + hours) to `{ humanStatus, nextStep, allowedActions }`.
 * Used by the shift hub, the dashboard cards, and the requests list so
 * the wording is identical everywhere and NO raw backend status reaches
 * the UI (hard rule).
 *
 * "Wat gebeurt er nu?" = nextStep — rendered on every klant surface.
 */

export type ClientAllowedAction =
  | "comment" // send a comment on the proposed chef
  | "change_request" // request a change to the shift
  | "cancel_request" // request a cancellation
  | "sign_hours" // approve submitted hours
  | "reject_hours" // dispute submitted hours
  | "rate_chef" // leave feedback after approval
  | "contact"; // contact card available

export type ClientShiftLabel = {
  humanStatus: string;
  nextStep: string;
  allowedActions: ClientAllowedAction[];
};

/** Live placements first, the furthest along on top. `draft` is missing on purpose: a concept is private. */
const PLACEMENT_ORDER = ["completed", "confirmed", "accepted", "proposed", "no_show", "cancelled", "rejected"];
/** Two chefs equally far: show the one who waits for the klant, then the one who is furthest behind. */
const HOURS_ORDER = [
  "submitted",
  "client_rejected",
  "admin_rejected",
  "draft",
  "client_signed",
  "admin_approved",
  "exported",
  "void",
];
/** Chefs who no longer work the shift. */
const ENDED = ["no_show", "cancelled", "rejected"];

/**
 * What the klant reads about one shift: the placement that decides it, and the words.
 * Give every placement its own hours, not the hours of the shift.
 */
export function clientShiftStatus<T extends { status: string; hoursStatus?: string | null }>(
  shiftStatus: string,
  placements: T[],
): { best: T | null; label: ClientShiftLabel } {
  const place = (p: T) =>
    PLACEMENT_ORDER.indexOf(p.status) * HOURS_ORDER.length +
    HOURS_ORDER.indexOf(p.hoursStatus ?? "draft");
  const best =
    placements
      .filter((p) => PLACEMENT_ORDER.includes(p.status))
      .sort((a, b) => place(a) - place(b))[0] ?? null;
  return {
    best,
    label: getClientShiftLabel({
      shiftStatus,
      hasPlacement: best !== null,
      placementStatus: best?.status,
      hoursStatus: best?.hoursStatus,
    }),
  };
}

/**
 * Inputs are the raw backend statuses. `placementStatus` is the placement
 * `clientShiftStatus` picked; `hoursStatus` is its shift_hours row status if
 * one exists. `hasPlacement=false` means the shift is still open with no chef
 * proposed.
 */
export function getClientShiftLabel(args: {
  shiftStatus: string;
  hasPlacement: boolean;
  placementStatus?: string | null;
  hoursStatus?: string | null;
}): ClientShiftLabel {
  const { hasPlacement, placementStatus, hoursStatus } = args;

  if (args.shiftStatus === "cancelled") {
    return {
      humanStatus: "Geannuleerd",
      nextStep: "Deze shift gaat niet door. Toch een chef nodig? Vraag een nieuwe dienst aan.",
      allowedActions: [],
    };
  }

  // Hours lifecycle takes precedence once a chef worked the shift. Hours that a chef who
  // dropped out never handed in say nothing.
  const neverComing =
    ENDED.includes(placementStatus ?? "") && ["draft", "void"].includes(hoursStatus ?? "");
  if (hoursStatus && !neverComing) {
    switch (hoursStatus) {
      case "submitted":
        return {
          humanStatus: "Uren wachten op jouw akkoord",
          nextStep: "Controleer de ingediende uren en geef akkoord (of niet).",
          allowedActions: ["sign_hours", "reject_hours", "contact"],
        };
      case "client_signed":
        return {
          humanStatus: "Door jou akkoord",
          nextStep: "Chef & Serve controleert de uren nu.",
          allowedActions: ["contact"],
        };
      case "client_rejected":
        return {
          humanStatus: "Uren teruggegeven aan chef",
          nextStep: "De chef past de uren aan en dient opnieuw in.",
          allowedActions: ["contact"],
        };
      case "admin_approved":
        return {
          humanStatus: "Goedgekeurd voor uitbetaling",
          nextStep: "Dit gaat mee in de administratie. Geef je chef feedback.",
          allowedActions: ["rate_chef", "contact"],
        };
      case "admin_rejected":
        return {
          humanStatus: "Uren in correctie",
          nextStep: "Chef & Serve stemt de uren af met de chef.",
          allowedActions: ["contact"],
        };
      case "exported":
        return {
          humanStatus: "Afgerond",
          nextStep: "De uren zijn verwerkt. Je hoeft niets meer te doen.",
          allowedActions: ["rate_chef"],
        };
      case "draft":
        // hours row exists but chef hasn't submitted
        return {
          humanStatus: "Uren nog niet ingediend",
          nextStep: "De chef vult de uren in na de shift.",
          allowedActions: ["contact"],
        };
      case "void":
        return {
          humanStatus: "Uren vervallen",
          nextStep: "Je hoeft voor deze shift niets te tekenen. Vragen? Bel het kantoor.",
          allowedActions: ["contact"],
        };
    }
  }

  // No hours yet — placement lifecycle.
  if (hasPlacement && placementStatus) {
    switch (placementStatus) {
      case "proposed":
        return {
          humanStatus: "Chef voorgesteld",
          nextStep: "Chef & Serve bevestigt de match. Je kunt een opmerking meesturen.",
          allowedActions: ["comment", "change_request", "cancel_request"],
        };
      case "accepted":
        return {
          humanStatus: "Chef heeft toegezegd",
          nextStep: "Chef & Serve bevestigt de shift definitief.",
          allowedActions: ["change_request", "cancel_request"],
        };
      case "confirmed":
        return {
          humanStatus: "Shift bevestigd",
          nextStep: "De chef komt op de afgesproken tijd.",
          allowedActions: ["change_request", "cancel_request", "contact"],
        };
      case "cancelled":
        return {
          humanStatus: "Chef valt uit",
          nextStep: "Chef & Serve zoekt een andere passende chef.",
          allowedActions: ["cancel_request"],
        };
      case "rejected":
        return {
          humanStatus: "Chef niet beschikbaar",
          nextStep: "Chef & Serve zoekt een andere passende chef.",
          allowedActions: ["cancel_request"],
        };
      case "no_show":
        return {
          humanStatus: "Chef niet verschenen",
          nextStep: "Chef & Serve neemt direct contact met je op.",
          allowedActions: ["contact"],
        };
      case "completed":
        return {
          humanStatus: "Shift afgerond",
          nextStep: "Wacht op de uren van de chef.",
          allowedActions: ["contact"],
        };
    }
  }

  // No placement — shift still open / being planned.
  return {
    humanStatus: "Wacht op planning",
    nextStep: "Chef & Serve zoekt een passende chef voor je.",
    allowedActions: ["cancel_request"],
  };
}

/** What a klant can ask to change on a shift (`proposed_change.topic`). */
export const SHIFT_CHANGE_TOPICS: Record<string, string> = {
  datetime: "Datum of tijd",
  headcount: "Aantal personen",
  role: "Rol (bijv. sous-chef → chef de partie)",
  other: "Iets anders",
};

/** Convenience: is a given action allowed for a label? */
export function actionAllowed(
  label: ClientShiftLabel,
  action: ClientAllowedAction,
): boolean {
  return label.allowedActions.includes(action);
}
