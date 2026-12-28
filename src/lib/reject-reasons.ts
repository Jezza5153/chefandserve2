/**
 * Why a chef says no to an offer: the choices on the form, and the only ones that are stored.
 * The words are in the dictionaries, under `shiftDetail.decline.reasons`.
 */
export const REJECT_REASONS = [
  "te_ver",
  "verkeerd_tijdstip",
  "al_bezet",
  "type_keuken",
  "geen_ontbijt",
  "geen_hotel",
  "klant_nee",
  "tarief",
  "anders",
] as const;

export type RejectReason = (typeof REJECT_REASONS)[number];

/** The chosen reason, or null for anything that is not on the form. */
export function rejectReason(value: string | null | undefined): RejectReason | null {
  return REJECT_REASONS.find((reason) => reason === value) ?? null;
}
