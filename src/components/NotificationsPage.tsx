/**
 * NotificationsPage — PR-CHEF-9.
 *
 * Shared body for /chef/notifications + /client/notifications +
 * /admin/notifications. Lists recent notifications with mark-as-read action.
 *
 * The mark-read server action must come from the caller (route page) since
 * server actions live with their pages.
 */

import { SubmitButton } from "@/components/forms/SubmitButton";
import { NotificationLink } from "@/components/NotificationLink";
import type { Notification } from "@/lib/db/schema";
import { formatDutchDay } from "@/lib/dutch-time";
import { getDict, type Dict } from "@/lib/i18n/get-dict";
import { DEFAULT_LOCALE, fill, INTL_TAG, type Locale } from "@/lib/i18n/locales";

export function NotificationsPage({
  rows,
  markReadAction,
  markAllReadAction,
  unreadCount,
  mayOpen = () => true,
  locale = DEFAULT_LOCALE,
}: {
  rows: Notification[];
  markReadAction: (formData: FormData) => Promise<void> | void;
  markAllReadAction: (formData: FormData) => Promise<void> | void;
  unreadCount: number;
  /** For the office, where rights differ. A page the reader may not open is no link. */
  mayOpen?: (href: string) => boolean;
  /** The language around the notifications. Their own text is stored in Dutch. */
  locale?: Locale;
}) {
  const dict = getDict(locale);
  const t = dict.notifications;
  const unread = rows.filter((r) => r.readAt === null);
  const read = rows.filter((r) => r.readAt !== null);

  return (
    <div>
      <p className="font-ui text-xs uppercase tracking-[0.18em] text-burgundy">
        {dict.nav.notifications}
      </p>
      <div className="mt-2 flex items-baseline justify-between gap-3">
        <h1 className="font-serif text-3xl text-ink-900 md:text-4xl">
          {unreadCount > 0 ? fill(t.unread, { n: unreadCount }) : t.noneNew}
        </h1>
        {unreadCount > 0 ? (
          <form action={markAllReadAction}>
            <SubmitButton className="shrink-0 rounded-full border border-burgundy/40 bg-white px-4 font-ui text-xs font-medium uppercase tracking-[0.15em] text-burgundy hover:bg-burgundy/5">
              {t.readAll}
            </SubmitButton>
          </form>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <p className="mt-10 rounded-lg border border-ink-200 bg-white p-8 text-center text-sm text-ink-700">
          {t.none}
        </p>
      ) : (
        <div className="mt-8 space-y-6">
          {unread.length > 0 ? (
            <section>
              <h2 className="font-ui text-xs uppercase tracking-[0.18em] text-burgundy">
                {t.newOnes}
              </h2>
              <ul className="mt-2 space-y-2">
                {unread.map((n) => (
                  <NotificationRow
                    key={n.id}
                    n={n}
                    markReadAction={markReadAction}
                    mayOpen={mayOpen}
                    locale={locale}
                  />
                ))}
              </ul>
            </section>
          ) : null}

          {read.length > 0 ? (
            <section>
              <h2 className="font-ui text-xs uppercase tracking-[0.18em] text-ink-600">
                {t.earlier}
              </h2>
              <ul className="mt-2 space-y-1">
                {read.map((n) => (
                  <NotificationRow
                    key={n.id}
                    n={n}
                    markReadAction={markReadAction}
                    mayOpen={mayOpen}
                    locale={locale}
                    muted
                  />
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}

function NotificationRow({
  n,
  markReadAction,
  mayOpen,
  locale,
  muted,
}: {
  n: Notification;
  markReadAction: (formData: FormData) => Promise<void> | void;
  mayOpen: (href: string) => boolean;
  locale: Locale;
  muted?: boolean;
}) {
  const t = getDict(locale).notifications;
  const closed = n.actionUrl !== null && !mayOpen(n.actionUrl);
  const body = (
    <>
      <div className="min-w-0 flex-1">
        <p className={muted ? "text-sm text-ink-600" : "font-serif text-base text-ink-900"}>
          {n.title}
        </p>
        {n.body ? (
          <p className={muted ? "text-xs text-ink-600" : "mt-0.5 text-sm text-ink-700"}>
            {n.body}
          </p>
        ) : null}
        <p className="mt-1 text-xs text-ink-600">
          {timeAgo(n.createdAt, locale, t)}
          {closed ? ` · ${t.noAccess}` : null}
        </p>
      </div>
    </>
  );

  const cls = muted
    ? "flex items-center justify-between gap-3 rounded border border-ink-200 bg-white px-4 py-2"
    : "flex items-center justify-between gap-3 rounded-lg border-2 border-burgundy/30 bg-burgundy/5 p-4";

  return (
    <li className={cls}>
      {n.actionUrl && !closed ? (
        <NotificationLink id={n.id} href={n.actionUrl} markReadAction={muted ? undefined : markReadAction}>
          {body}
        </NotificationLink>
      ) : (
        body
      )}
      {!muted ? (
        <form action={markReadAction}>
          <input type="hidden" name="notificationId" value={n.id} />
          <SubmitButton className="shrink-0 rounded-full border border-burgundy/40 bg-white px-4 font-ui text-xs font-medium uppercase tracking-[0.15em] text-burgundy hover:bg-burgundy/5">
            {t.read}
          </SubmitButton>
        </form>
      ) : null}
    </li>
  );
}

function timeAgo(d: Date | string, locale: Locale, t: Dict["notifications"]): string {
  const ms = Date.now() - new Date(d).getTime();
  const min = Math.floor(ms / 60000);
  if (min < 1) return t.justNow;
  if (min < 60) return fill(t.minutesAgo, { n: min });
  const hr = Math.floor(min / 60);
  if (hr < 24) return fill(t.hoursAgo, { n: hr });
  const day = Math.floor(hr / 24);
  if (day < 30) return fill(t.daysAgo, { n: day });
  return formatDutchDay(d, { day: "numeric", month: "short", year: "numeric" }, INTL_TAG[locale]);
}
