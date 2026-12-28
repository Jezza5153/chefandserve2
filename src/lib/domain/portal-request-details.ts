/**
 * What a client asked for in the portal beside the role and the day, as it lies in `rawPayload` of
 * the request. Pure, so a form in the browser can use it too.
 *
 * Times are Dutch clock times on the day of the request. Null is "weet ik nog niet": show it as
 * unknown, never as a time. A field that was not asked is not there at all.
 */
export type RequestDetails = {
  startTime?: string | null;
  endTime?: string | null;
  breakMinutes?: number | null;
  onsiteContactName?: string | null;
  onsiteContactPhone?: string | null;
  clientReference?: string | null;
};

/** An end that is not after the start is on the next day. */
export const endsNextDay = (start: string, end: string) => start !== "" && end !== "" && end <= start;

/** The same after sending: the payload is what somebody once sent, so nothing in it is certain. */
export function readRequestDetails(rawPayload: unknown): RequestDetails {
  if (!rawPayload || typeof rawPayload !== "object" || !("startTime" in rawPayload || "clientReference" in rawPayload)) return {};
  const raw = rawPayload as Record<string, unknown>;
  const text = (key: string) => (typeof raw[key] === "string" && raw[key] ? raw[key] : null);
  const time = (key: string) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(text(key) ?? "") ? text(key) : null);
  return {
    ...("startTime" in raw && {
      startTime: time("startTime"),
      endTime: time("endTime"),
      breakMinutes: typeof raw.breakMinutes === "number" ? raw.breakMinutes : null,
      onsiteContactName: text("onsiteContactName"),
      onsiteContactPhone: text("onsiteContactPhone"),
    }),
    ...("clientReference" in raw && { clientReference: text("clientReference") }),
  };
}

/** "22:00 – 06:00 (loopt door tot de volgende dag)", or what is not known yet. Null when it was not asked. */
export function requestTimes({ startTime, endTime }: RequestDetails): string | null {
  if (startTime === undefined) return null;
  if (!startTime && !endTime) return "nog niet bekend";
  if (!endTime) return `vanaf ${startTime}, eindtijd nog niet bekend`;
  if (!startTime) return `tot ${endTime}, begintijd nog niet bekend`;
  return `${startTime} – ${endTime}${endsNextDay(startTime, endTime) ? " (loopt door tot de volgende dag)" : ""}`;
}

/** What the office reads under a request: only what was asked, in the order of the form. */
export function requestDetailRows(rawPayload: unknown): { label: string; value: string }[] {
  const asked = readRequestDetails(rawPayload);
  const contact = [asked.onsiteContactName, asked.onsiteContactPhone].filter(Boolean).join(", ");
  return [
    { label: "Tijden", value: requestTimes(asked) },
    { label: "Pauze", value: asked.breakMinutes == null ? null : `${asked.breakMinutes} minuten` },
    { label: "Melden bij", value: contact || null },
    { label: "Ordernummer klant", value: asked.clientReference || null },
  ].flatMap(({ label, value }) => (value ? [{ label, value }] : []));
}
