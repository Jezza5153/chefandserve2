/**
 * /client/calendar.ics?token=… — PR-CHEF-11.
 *
 * Klant calendar feed: every placement at this klant but a concept. One that is off stays in it, with
 * STATUS:CANCELLED, so that a calendar app replaces what it has. Not every app hides it then, so the
 * title says it too. Without access to the portal the feed is closed too.
 *
 * The link needs no login and a phone keeps what it once read: the name of a chef stands in it only
 * after a yes and while that chef is on the shift.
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
import { getClientShiftLabel } from "@/lib/client-shift-labels";
import { clientAddress, shiftAddress } from "@/lib/domain/chef-today";
import { formatShiftRole } from "@/lib/labels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

  const [client] = await db
    .select({ id: clients.id, name: clients.companyName })
    .from(clients)
    .where(eq(clients.userId, userId))
    .limit(1);
  if (!client) return new Response("No client profile", { status: 404 });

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
      chefName: chefs.fullName,
    })
    .from(placements)
    .innerJoin(shifts, eq(shifts.id, placements.shiftId))
    .innerJoin(clients, eq(clients.id, shifts.clientId))
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    // PR-PLANBORD-1: a draft concept must NEVER reach the klant's calendar feed.
    .where(and(eq(shifts.clientId, client.id), ne(placements.status, "draft")));

  const ics = buildIcs({
    calendarName: `Chef & Serve — ${client.name}`,
    events: rows.map((r) => {
      const status = bookingStatus(r);
      const role = formatShiftRole(r.shiftRole);
      const { humanStatus } = getClientShiftLabel({
        shiftStatus: r.shiftStatus,
        hasPlacement: true,
        placementStatus: r.status,
      });
      const booking = {
        uid: placementUid(r.placementId),
        startsAt: new Date(r.shiftStart),
        endsAt: new Date(r.shiftEnd),
        status,
      };
      if (status === "CANCELLED") {
        return {
          ...booking,
          summary: `${humanStatus}: ${role}`,
          description:
            r.shiftStatus === "cancelled" ? humanStatus : `${humanStatus}. Kijk in het portaal hoe het nu met deze shift staat.`,
        };
      }
      const chef = status === "CONFIRMED" ? r.chefName : null;
      return {
        ...booking,
        summary: `${role}: ${chef ?? humanStatus}`,
        description: chef ? `Chef: ${chef} · ${humanStatus}` : humanStatus,
        location: shiftAddress(r.place, r.clientPlace) ?? undefined,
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
