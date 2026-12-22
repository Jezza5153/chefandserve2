/**
 * GET /api/chef-document/[id] — generic chef-document download.
 *
 * PR-CHEF-12. Like /api/chef-photo/[id] but for ANY document type (CV,
 * certificate, id_document, etc.). Same ownership pattern:
 *   - chef themselves: always allowed for their own docs
 *   - office staff who may open the chef's page (chefs.write): allowed for any
 *   - klant: allowed ONLY when doc.clientVisible=true AND status='verified'
 *     AND the klant has a CONFIRMED placement involving this chef
 *
 * Soft-deleted docs → 404. R2-not-configured → 404.
 *
 * Returns a 302 redirect to a 15-minute presigned R2 URL. Every visit leaves one line in the
 * audit log; an identity paper is not handed out without it.
 */

import { and, eq, inArray, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";

import { auth } from "@/lib/auth";
import { consentMissing } from "@/lib/consent";
import { db } from "@/lib/db/client";
import {
  chefDocuments,
  chefs,
  clients,
  placements,
  shifts,
} from "@/lib/db/schema";
import { logDownload } from "@/lib/download-log";
import { hasPermission } from "@/lib/permissions";
import { getDownloadUrl, r2IsConfigured } from "@/lib/r2";

export const dynamic = "force-dynamic";

const IDENTITY_PAPERS = ["id_document", "id_copy_front", "id_copy_back", "bsn_registration", "bank_card"];

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await auth();
  if (!session?.user?.id) {
    return new NextResponse("Unauthorized", { status: 401 });
  }
  if (await consentMissing(session.user)) return new NextResponse("Forbidden", { status: 403 });
  if (!r2IsConfigured()) {
    return new NextResponse("Not Found", { status: 404 });
  }

  const { id } = await ctx.params;
  const userId = session.user.id;

  const [doc] = await db
    .select({
      r2Key: chefDocuments.r2Key,
      chefId: chefDocuments.chefId,
      type: chefDocuments.type,
      clientVisible: chefDocuments.clientVisible,
      status: chefDocuments.status,
    })
    .from(chefDocuments)
    .where(and(eq(chefDocuments.id, id), isNull(chefDocuments.deletedAt)))
    .limit(1);

  if (!doc) return new NextResponse("Not Found", { status: 404 });

  const open = async () => {
    const stop = await logDownload({
      userId,
      resource: "chef_documents",
      resourceId: id,
      details: { chefId: doc.chefId, type: doc.type },
      required: IDENTITY_PAPERS.includes(doc.type),
    });
    if (stop) return stop;
    const answer = NextResponse.redirect(await getDownloadUrl(doc.r2Key), 302);
    answer.headers.set("Cache-Control", "no-store");
    return answer;
  };

  if (await hasPermission(session, "chefs", "write")) return open();

  // Owning chef
  if (session.user.kind === "chef") {
    const [chef] = await db
      .select({ userId: chefs.userId })
      .from(chefs)
      .where(eq(chefs.id, doc.chefId))
      .limit(1);
    if (chef?.userId === userId) return open();
    return new NextResponse("Forbidden", { status: 403 });
  }

  // Klant — visibility-gated AND must have a CONFIRMED placement involving this chef
  if (session.user.kind === "client") {
    if (!doc.clientVisible || doc.status !== "verified") {
      return new NextResponse("Forbidden", { status: 403 });
    }
    const [client] = await db
      .select({ id: clients.id })
      .from(clients)
      .where(eq(clients.userId, userId))
      .limit(1);
    if (!client) return new NextResponse("Forbidden", { status: 403 });

    // Does this klant have a confirmed placement with this chef?
    const rows = await db
      .select({ id: placements.id })
      .from(placements)
      .innerJoin(shifts, eq(shifts.id, placements.shiftId))
      .where(
        and(
          eq(placements.chefId, doc.chefId),
          eq(shifts.clientId, client.id),
          inArray(placements.status, ["confirmed", "completed"]),
        ),
      )
      .limit(1);
    if (rows.length === 0) {
      return new NextResponse("Forbidden", { status: 403 });
    }

    return open();
  }

  return new NextResponse("Forbidden", { status: 403 });
}
