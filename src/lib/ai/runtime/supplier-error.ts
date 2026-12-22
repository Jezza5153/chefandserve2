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
  /** The supplier does not accept what we sent. */
  | "refused";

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
};
