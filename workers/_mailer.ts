/**
 * The only place that talks to the mail service.
 *
 * It decides where a mail goes. In production: to the person. Everywhere else: to the one test
 * mailbox in MAIL_REDIRECT_TO, with the real address in the subject, or nowhere when that is empty.
 *
 * Production is APP_ENV=production, or VERCEL_ENV=production when APP_ENV is not set. Railway does
 * not say: its own environment name is "production" for every new project, so there APP_ENV is
 * needed. Not known counts as not production, and so does a name we do not know.
 *
 * No imports, on purpose: `workers/` is deployed without `src/` and uses a copy of this file.
 */

export type MailAttachment = {
  filename: string;
  /** The bytes, or the same in base64. The mail service reads the kind of file from its name. */
  content: Buffer | string;
};

export type Mail = {
  to: string | string[];
  cc?: string | string[];
  subject: string;
  html: string;
  /** How the reader reaches the office. Closes every mail; answers go to this address. */
  office: { email: string; phone: string | null };
  /** Only when an answer must go to somebody else than the office. */
  replyTo?: string;
  attachments?: MailAttachment[];
  /** The mail service sends the same key with the same mail only once a day. */
  idempotencyKey?: string;
};

export type MailResult = (
  | {
      ok: true;
      id: string;
      /** Set when everybody got a mail of their own: whose id is whose. Then `id` is all of them, with commas. */
      parts?: { address: string; id: string }[];
      /** Who did not get it, while others did. */
      missed?: { address: string; error: string }[];
    }
  | { ok: false; error: string }
) & {
  /** Set when the mail did not go to the person: what happened to it instead. */
  diverted?: string;
};

type Settings = Record<string, string | undefined>;
type Answer = { ok: true; id: string } | { ok: false; status: number; error: string };

/** Does mail go to the person it is for? */
export function mailIsLive(settings: Settings = process.env): boolean {
  // Pasted into a dashboard it can have a capital or a line end.
  const name = settings.APP_ENV?.trim().toLowerCase();
  if (name) return name === "production";
  // `next dev` or a script with settings pulled from production is still somebody's laptop.
  return settings.VERCEL_ENV === "production" && settings.NODE_ENV === "production";
}

/** Why nothing may leave for these people from this environment. Null: it may. */
export function heldBack(addresses: string[]): string | null {
  // `.invalid` never belongs to anybody (RFC 2606), so there is nobody to protect. The tests use it.
  const nobodyReal = addresses.every((address) => address.endsWith(".invalid"));
  if (mailIsLive() || process.env.MAIL_REDIRECT_TO?.trim() || nobodyReal) return null;
  return "Mail staat uit: dit is niet de echte omgeving en er is geen testmailbox ingesteld.";
}

/** The last lines of every mail. No number known: only the address, never a made-up number. */
export function withOffice(html: string, { email, phone }: Mail["office"]): string {
  const link = (href: string, text: string) => `<a href="${href}" style="color:#801B2B">${text}</a>`;
  const call = phone ? `Bel kantoor: ${link(`tel:${phone.replace(/[^\d+]/g, "")}`, phone)}, of mail` : "Mail kantoor:";
  const footer =
    '<p style="max-width:520px;margin:16px auto;padding:0 20px;text-align:center;font-family:sans-serif;font-size:13px;line-height:1.6;color:#555">' +
    `Vragen of haast? ${call} ${link(`mailto:${email}`, email)}.</p>`;
  const end = html.lastIndexOf("</body>");
  return end < 0 ? html + footer : html.slice(0, end) + footer + html.slice(end);
}

const ANSWER_WITHIN_MS = 10_000;

async function post(mail: Record<string, unknown>, idempotencyKey?: string, again = true): Promise<Answer> {
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify(mail),
      // Somebody is waiting for the screen behind this.
      signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; name?: string; message?: string };
    if (res.ok) return { ok: true, id: body.id ?? "unknown" };
    // The service takes only a few mails a second. The day limit is also a 429: waiting does not help there.
    // The other one: somebody is sending this same mail right now. A moment later the answer is its id.
    if (again && (body.name === "rate_limit_exceeded" || body.name === "concurrent_idempotent_requests")) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      return post(mail, idempotencyKey, false);
    }
    return { ok: false, status: res.status, error: body.message ?? `HTTP ${res.status}` };
  } catch (e) {
    const why = e instanceof Error ? ` (${e.message})` : "";
    return { ok: false, status: 0, error: `de maildienst gaf geen antwoord${why}` };
  }
}

const list = (value: string | string[] | undefined) => (value === undefined ? [] : [value].flat());

/** Send one mail. Never throws. */
export async function deliver(mail: Mail): Promise<MailResult> {
  const { RESEND_API_KEY, RESEND_FROM_EMAIL, MAIL_REDIRECT_TO } = process.env;
  const to = list(mail.to);
  const cc = list(mail.cc);
  const content = {
    from: RESEND_FROM_EMAIL,
    reply_to: mail.replyTo ?? mail.office.email,
    subject: mail.subject,
    html: withOffice(mail.html, mail.office),
    // Over the wire only base64 is documented; JSON would make a list of numbers of a Buffer.
    attachments: mail.attachments?.map(({ filename, content }) => ({
      filename,
      content: typeof content === "string" ? content : content.toString("base64"),
    })),
  };
  const everybody = [...new Set([...to, ...cc])];

  const testMailbox = MAIL_REDIRECT_TO?.trim();
  const reason = heldBack(everybody);
  if (reason) {
    console.warn(`[mail] held back, this is not production and MAIL_REDIRECT_TO is empty: ${mail.subject}`);
    return { ok: false, error: reason, diverted: reason };
  }
  if (!RESEND_API_KEY) return { ok: false, error: "RESEND_API_KEY not set" };
  if (!RESEND_FROM_EMAIL) return { ok: false, error: "RESEND_FROM_EMAIL not set" };

  if (!mailIsLive() && testMailbox) {
    const subject = `[TEST voor ${everybody.join(", ")}] ${mail.subject}`;
    // Its own key: with the same one the mail service would refuse the real mail of that day.
    const key = mail.idempotencyKey && `test-${mail.idempotencyKey}`;
    const sent = await post({ ...content, to: [testMailbox], subject }, key);
    if (sent.ok) return { ok: true, id: sent.id, diverted: "Ging naar de testmailbox, niet naar de ontvanger." };
    return { ok: false, error: sent.error, diverted: `Ook de testmailbox kreeg deze mail niet: ${sent.error}` };
  }

  const sent = await post({ ...content, to, cc: mail.cc ? cc : undefined }, mail.idempotencyKey);
  if (sent.ok) return { ok: true, id: sent.id };
  // One bad address makes the service refuse the mail for everybody. Then each gets their own.
  // Only after a 4xx about the content: with no answer the first mail may have left after all.
  if (everybody.length < 2 || ![400, 422].includes(sent.status)) return { ok: false, error: sent.error };
  const parts: { address: string; id: string }[] = [];
  const missed: { address: string; error: string }[] = [];
  for (const address of everybody) {
    // Its own key: with the one of the whole mail only the first of them would leave. The name of the
    // person is in it and not a number, so another order of the same people still finds the same key.
    const key = mail.idempotencyKey && `${mail.idempotencyKey}-${encodeURIComponent(address)}`.slice(0, 256);
    const answer = await post({ ...content, to: [address] }, key);
    if (answer.ok) parts.push({ address, id: answer.id });
    else missed.push({ address, error: answer.error });
  }
  if (parts.length === 0) return { ok: false, error: sent.error };
  return { ok: true, id: parts.map((part) => part.id).join(), parts, missed };
}
