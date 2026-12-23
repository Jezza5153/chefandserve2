/**
 * NotificationsPage — PR-CHEF-9.
 *
 * Shared body for /chef/notifications + /client/notifications +
 * /admin/notifications. Lists recent notifications with mark-as-read action.
 *
 * The mark-read server action must come from the caller (route page) since
 * server actions live with their pages.
 */

import { NotificationLink } from "@/components/NotificationLink";
import type { Notification } from "@/lib/db/schema";
import { formatDutchDay } from "@/lib/dutch-time";

export function NotificationsPage({
  rows,
  markReadAction,
  markAllReadAction,
  unreadCount,
  mayOpen = () => true,
}: {
  rows: Notification[];
  markReadAction: (formData: FormData) => Promise<void> | void;
  markAllReadAction: (formData: FormData) => Promise<void> | void;
  unreadCount: number;
  /** For the office, where rights differ. A page the reader may not open is no link. */
  mayOpen?: (href: string) => boolean;
}) {
  const unread = rows.filter((r) => r.readAt === null);
  const read = rows.filter((r) => r.readAt !== null);

  return (
    <div>
      <p className="font-ui text-xs uppercase tracking-[0.18em] text-burgundy">
        Meldingen
      </p>
      <div className="mt-2 flex items-baseline justify-between gap-3">
        <h1 className="font-serif text-3xl text-ink-900 md:text-4xl">
          {unreadCount > 0 ? `${unreadCount} nieuw` : "Geen nieuwe meldingen"}
        </h1>
        {unreadCount > 0 ? (
          <form action={markAllReadAction}>
            <button
              type="submit"
              className="min-h-11 shrink-0 rounded-full border border-burgundy/40 bg-white px-4 font-ui text-xs font-medium uppercase tracking-[0.15em] text-burgundy hover:bg-burgundy/5"
            >
              Markeer alles gelezen
            </button>
          </form>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <p className="mt-10 rounded-lg border border-ink-200 bg-white p-8 text-center text-sm text-ink-700">
          Geen meldingen — alles is bijgewerkt.
        </p>
      ) : (
        <div className="mt-8 space-y-6">
          {unread.length > 0 ? (
            <section>
              <h2 className="font-ui text-xs uppercase tracking-[0.18em] text-burgundy">
                Ongelezen
              </h2>
              <ul className="mt-2 space-y-2">
                {unread.map((n) => (
                  <NotificationRow
                    key={n.id}
                    n={n}
                    markReadAction={markReadAction}
                    mayOpen={mayOpen}
                  />
                ))}
              </ul>
            </section>
          ) : null}

          {read.length > 0 ? (
            <section>
              <h2 className="font-ui text-xs uppercase tracking-[0.18em] text-ink-600">
                Eerder
              </h2>
              <ul className="mt-2 space-y-1">
                {read.map((n) => (
                  <NotificationRow
                    key={n.id}
                    n={n}
                    markReadAction={markReadAction}
                    mayOpen={mayOpen}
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
  muted,
}: {
  n: Notification;
  markReadAction: (formData: FormData) => Promise<void> | void;
  mayOpen: (href: string) => boolean;
  muted?: boolean;
}) {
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
          {timeAgo(n.createdAt)}
          {closed ? " · Je hebt geen toegang tot de pagina hierbij." : null}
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
          <button
            type="submit"
            className="min-h-11 shrink-0 rounded-full border border-burgundy/40 bg-white px-4 font-ui text-xs font-medium uppercase tracking-[0.15em] text-burgundy hover:bg-burgundy/5"
          >
            Gelezen
          </button>
        </form>
      ) : null}
    </li>
  );
}

function timeAgo(d: Date | string): string {
  const ms = Date.now() - new Date(d).getTime();
  const min = Math.floor(ms / 60000);
  if (min < 1) return "zojuist";
  if (min < 60) return `${min} min geleden`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} u geleden`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} d geleden`;
  return formatDutchDay(d, { day: "numeric", month: "short", year: "numeric" });
}
