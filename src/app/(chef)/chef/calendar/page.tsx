/**
 * /chef/calendar — PR-CHEF-11.
 *
 * Shows the chef's ICS feed URL with copy-to-clipboard + instructions.
 * Lazy-creates calendarTokenSecret on first visit.
 */

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";

import { CopyUrlBlock } from "@/components/CopyUrlBlock";
import { btnClass, btnSecondaryClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { deriveCalendarToken, newCalendarSecret } from "@/lib/calendar/ics";
import { DEFAULT_LOCALE } from "@/lib/i18n/locales";
import { getI18n } from "@/lib/i18n/server";
import { requireAuth } from "@/lib/permissions";

export const metadata = { title: "Agenda" };
export const dynamic = "force-dynamic";

async function rotateSecret() {
  "use server";
  const session = await requireAuth();
  await db
    .update(users)
    .set({ calendarTokenSecret: newCalendarSecret(), updatedAt: new Date() })
    .where(eq(users.id, session.user.id));
  revalidatePath("/chef/calendar");
}

export default async function ChefCalendarPage() {
  const session = await requireAuth("/chef/calendar");
  const { dict: t, locale } = await getI18n();

  // Lazy issue
  let [u] = await db
    .select({ secret: users.calendarTokenSecret })
    .from(users)
    .where(eq(users.id, session.user.id))
    .limit(1);
  if (!u?.secret) {
    const secret = newCalendarSecret();
    await db
      .update(users)
      .set({ calendarTokenSecret: secret, updatedAt: new Date() })
      .where(eq(users.id, session.user.id));
    u = { secret };
  }

  const token = deriveCalendarToken({ userId: session.user.id, secret: u.secret! });
  const origin = process.env.NEXT_PUBLIC_APP_URL ?? "https://chefandserve2.vercel.app";
  // The phone that reads the feed does not know the choice of language, so the link does.
  const icsUrl = `${origin}/chef/calendar.ics?token=${token}${locale === DEFAULT_LOCALE ? "" : `&lang=${locale}`}`;

  return (
    <div>
      <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
        {t.calendar.eyebrow}
      </p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">
        {t.calendar.title}
      </h1>
      <p className="mt-4 max-w-prose text-sm leading-relaxed text-ink-700">{t.calendar.intro}</p>

      <CopyUrlBlock url={icsUrl} />

      {/* A phone and a Mac open this address in their own calendar and ask to subscribe. */}
      <p className="mt-4">
        <a
          href={icsUrl.replace(/^https?:/, "webcal:")}
          className={`${btnSecondaryClass} inline-flex min-h-11 items-center border-burgundy/40 text-burgundy`}
        >
          {t.calendar.open}
        </a>
      </p>
      <p className="mt-2 max-w-prose text-sm text-ink-700">{t.calendar.openHint}</p>

      <section className="mt-8 rounded-lg border border-ink-200 bg-white p-5">
        <h2 className="font-serif text-lg text-ink-900">{t.calendar.howTo}</h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-ink-700">
          <li>{t.calendar.stepCopy}</li>
          <li>
            <strong>{t.calendar.iphoneLabel}</strong>
            {t.calendar.iphoneBody}
          </li>
          <li>
            <strong>{t.calendar.androidLabel}</strong>
            {t.calendar.androidPre}
            <a
              href="https://calendar.google.com/calendar/u/0/r/settings/addbyurl"
              target="_blank"
              rel="noopener noreferrer"
              className="text-burgundy hover:underline"
            >
              {t.calendar.androidLink}
            </a>
            {t.calendar.androidPost}
          </li>
          <li>
            <strong>{t.calendar.outlookLabel}</strong>
            {t.calendar.outlookBody}
          </li>
        </ol>
      </section>

      <section className="mt-8 rounded-lg border border-burgundy/20 bg-burgundy/5 p-5">
        <h2 className="font-serif text-base text-ink-900">{t.calendar.leakedTitle}</h2>
        <p className="mt-2 text-sm text-ink-700">{t.calendar.leakedBody}</p>
        <form action={rotateSecret} className="mt-3">
          <SubmitButton busyText={t.common.busy} className={btnClass}>
            {t.calendar.regenerate}
          </SubmitButton>
        </form>
      </section>
    </div>
  );
}
