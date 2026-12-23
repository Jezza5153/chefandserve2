/**
 * Why a call to the model failed, without the supplier's own words. The original message goes to
 * the server log; a screen only ever gets `SUPPLIER_ERROR_TEXT`.
 */
export type SupplierErrorKind =
  /** Nothing left to pay with. Every next call fails too, until somebody tops up. */
  | "no_credit"
  /** The key is wrong or was withdrawn. */
  | "bad_key"
  /** Too many calls, an outage or a lost connection. Later it works again. */
  | "busy"
  /** The supplier does not accept what we sent. Another model may. */
  | "refused"
  /** The monthly limit on spending is reached. It works again next month, or when the limit goes up. */
  | "over_budget"
  /** An earlier part of the conversation is no longer what the supplier saw. Only a new one can go on. */
  | "other_conversation"
  /** A mistake in our request. No model accepts it, and trying again does not help. */
  | "bad_request";

export class SupplierError extends Error {
  constructor(
    readonly kind: SupplierErrorKind,
    detail: string,
  ) {
    super(detail);
    this.name = "SupplierError";
  }
}

export const SUPPLIER_ERROR_TEXT: Record<SupplierErrorKind, string> = {
  no_credit: "De assistent is tijdelijk niet beschikbaar.",
  bad_key: "De assistent is tijdelijk niet beschikbaar.",
  busy: "Het is nu druk. Probeer het over een paar minuten opnieuw.",
  refused: "Er ging iets mis. Stel je vraag opnieuw, of probeer het later.",
  over_budget:
    "Het maandbudget van de assistent is op. Als het budget omhoog gaat of een nieuwe maand begint, werkt hij weer.",
  other_conversation: "Dit gesprek kan niet verder. Begin een nieuw gesprek en stel je vraag opnieuw.",
  bad_request: "Er ging iets mis. Dit is gemeld. Probeer het later opnieuw.",
};
