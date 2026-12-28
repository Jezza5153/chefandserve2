/**
 * POST /api/impersonate/[userId] — start "Bekijk als" (Phase B).
 *
 * Hardened: POST only · real super_admin only (reads `auth()`, the REAL JWT
 * session — never the impersonation overlay) · same-origin check · fixed
 * redirect by target kind (no open redirect, no querystring target). A refusal
 * sends the browser to a page that says why nothing started. Setting
 * the cookie only takes effect via `applyImpersonation`, which re-verifies
 * every guard on each request.
 */

import { NextResponse, type NextRequest } from "next/server";
import { eq } from "drizzle-orm";

import { auth } from "@/lib/auth";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { startImpersonation, stopImpersonation } from "@/lib/domain/impersonation";
import { defaultLandingFor } from "@/lib/permissions";
import { answerUrl, PORTAL_ANSWERS, type PortalAnswerCode } from "@/lib/portal-answers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const USERS = "/admin/system/users";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  const goTo = (path: string) => NextResponse.redirect(new URL(path, req.nextUrl.origin), { status: 303 });

  const real = await auth();
  if (!real?.user) return goTo(`/login?next=${encodeURIComponent(USERS)}`);
  // As every page does for somebody without the right for it.
  if (!real.user.roles?.includes("super_admin")) return goTo(defaultLandingFor(real.user.roles ?? []));

  // CSRF: a same-origin form POST sends Origin = our host.
  const origin = req.headers.get("origin");
  if (origin && (origin === "null" || new URL(origin).host !== req.nextUrl.host)) {
    return goTo(answerUrl(USERS, PORTAL_ANSWERS, "view_as_elsewhere"));
  }

  // Somebody who still looks along as another person cannot open the pages below. So that ends first.
  const refuse = async (path: string, code: PortalAnswerCode) => {
    await stopImpersonation();
    return goTo(answerUrl(path, PORTAL_ANSWERS, code));
  };

  const { userId } = await params;
  const target = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!target) return refuse(USERS, "view_as_gone");
  if (target.status !== "active") return refuse(`${USERS}/${target.id}`, "view_as_inactive");

  const result = await startImpersonation(userId, real.user.id);
  if (!result.ok) return refuse(`${USERS}/${target.id}`, "view_as_not_allowed");

  // Fixed redirect targets only — never a caller-supplied URL.
  const dest =
    target.kind === "chef" ? "/chef" : target.kind === "client" ? "/client" : "/admin/business";
  return goTo(dest);
}
