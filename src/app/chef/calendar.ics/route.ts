/**
 * /chef/calendar.ics?token=… — PR-CHEF-11.
 *
 * Public-by-token ICS feed for a chef. Token authenticated via
 * users.calendarTokenSecret (rotate to revoke). Without access to the portal
 * the feed is closed too.
 *
 * Returns every placement but a concept. One that is off stays in it, with STATUS:CANCELLED, so that
 * a calendar app replaces what it has. Not every app hides it then, so the title says it too.
 *
 * The link needs no login and a phone keeps what it once read: who to ask for stands in it only after
 * a yes and while the shift stands. The arrival text never does, it can hold the code of a gate.
 */

import { and, eq, ne } from "drizzle-orm";
import { NextResponse } from "next/server";

import { db } from "@/lib/db/client";
import { chefs, clients, placements, shifts, users } from "@/lib/db/schema";
import {
  bookingStatus,
  buildIcs,
  icsEtag,
  parseCalendarToken,
  placementUid,
} from "@/lib/calendar/ics";
import { clientAddress, NO_ADDRESS_YET, shiftAddress } from "@/lib/domain/chef-today";
import { onsiteContacts } from "@/lib/domain/onsite-contact";
import { getDict, type Dict } from "@/lib/i18n/get-dict";
import { roleIn } from "@/lib/i18n/in-words";
import { asLocale, fill } from "@/lib/i18n/locales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The words of the page of the shift. */
const whyOff = (booking: { status: string; shiftStatus: string }, t: Dict) =>
  booking.shiftStatus === "cancelled"
    ? t.shifts.status.cancelled
    : t.shifts.status[booking.status as keyof Dict["shifts"]["status"]];

export async function GET(req: Request) {
  const url = new URL(req.url);
  const token = url.searchParams.get("token") ?? "";
  if (!token) return new Response("Token required", { status: 401 });

  const userId = await parseCalendarToken({
    token,
    lookupSecret: async (uid) => {
      const [u] = await db
        .select({ secret: users.calendarTokenSecret })
        .from(users)
        .where(and(eq(users.id, uid), ne(users.status, "disabled")))
        .limit(1);
      return u?.secret ?? null;
    },
  });
  if (!userId) return new Response("Invalid token", { status: 401 });

  // Confirm chef linked to this user
  const [chef] = await db
    .select({ id: chefs.id, name: chefs.fullName })
    .from(chefs)
    .where(eq(chefs.userId, userId))
    .limit(1);
  if (!chef) return new Response("No chef profile", { status: 404 });

  // All placements for this chef
  const rows = await db
    .select({
      placementId: placements.id,
      status: placements.status,
      shiftStatus: shifts.status,
      shiftStart: shifts.startsAt,
      shiftEnd: shifts.endsAt,
      shiftRole: shifts.roleNeeded,
      place: { location: shifts.location, city: shifts.city },
      clientPlace: clientAddress,
      clientName: clients.companyName,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    // PR-PLANBORD-1: a draft concept must NEVER reach the chef's calendar feed.
    .where(and(eq(placements.chefId, chef.id), ne(placements.status, "draft")));

  // A phone has no cookie with the language: it stands in the link that the chef copied.
  const t = getDict(asLocale(url.searchParams.get("lang")));
  const contacts = await onsiteContacts(
    rows.filter((r) => bookingStatus(r) !== "CANCELLED").map((r) => r.placementId),
  );

  const ics = buildIcs({
    calendarName: `Chef & Serve — ${chef.name}`,
    events: rows.map((r) => {
      const status = bookingStatus(r);
      const off = status === "CANCELLED";
      const contact = contacts.get(r.placementId);
      const title = fill(t.calendar.eventTitle, { role: roleIn(t, r.shiftRole), client: r.clientName });
      return {
        uid: placementUid(r.placementId),
        summary: off ? `${whyOff(r, t)}: ${title}` : title,
        description: [
          fill(t.calendar.eventClient, { client: r.clientName }),
          contact?.name ? fill(t.shiftDetail.askFor, { name: contact.name }) : null,
          contact?.phone,
        ]
          .filter(Boolean)
          .join(" · "),
        location: off
          ? undefined
          : shiftAddress(r.place, r.clientPlace)?.replace(NO_ADDRESS_YET, t.calendar.noAddressYet),
        startsAt: new Date(r.shiftStart),
        endsAt: new Date(r.shiftEnd),
        status,
      };
    }),
  });

  return new NextResponse(ics, {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Cache-Control": "private, max-age=60",
      ETag: `"${icsEtag(ics)}"`,
    },
  });
}
