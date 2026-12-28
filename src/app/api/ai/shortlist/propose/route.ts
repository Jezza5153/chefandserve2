/**
 * POST /api/ai/shortlist/propose — P5a-2 action behind the AI shortlist's "Stel voor"
 * button. Proposes one chef for one shift through the SAME audited domain mutation the
 * dashboard fill-drawer uses (proposePlacement) — the deliberate click IS the confirmation,
 * no AI round-trip. Returns JSON (not a redirect) so the chat shows an inline result.
 *
 * Guards: shifts.write (owner / super_admin / planner via RBAC); actor is auth-resolved
 * (session.user.id) and NEVER taken from the body. Dark behind AI_SHORTLIST_ACTIONS_ENABLED.
 * No override here — a chef with something in the way is proposed from the shift page, where the
 * panel asks for a reason.
 */
import { NextResponse } from "next/server";

import { VIEWING_AS } from "@/lib/ai/runtime/agent";
import { auth } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { env } from "@/lib/env";
import { isImpersonating } from "@/lib/domain/impersonation";
import { proposePlacement } from "@/lib/domain/matching";
import { reasonHelps, shiftIsOff } from "@/lib/domain/placement-guard";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  if (env.AI_SHORTLIST_ACTIONS_ENABLED !== "true") {
    return NextResponse.json({ ok: false, message: "Deze actie staat uit." }, { status: 404 });
  }

  const session = await auth();
  if (!session?.user?.id) return new NextResponse("Unauthorized", { status: 401 });
  if (!(await hasPermission(session, "shifts", "write"))) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  if (await isImpersonating()) {
    return NextResponse.json({ ok: false, message: `Er is niets uitgevoerd. ${VIEWING_AS}` }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new NextResponse("Bad Request", { status: 400 });
  }
  const b = (body ?? {}) as { shiftId?: unknown; chefId?: unknown; matchScore?: unknown };
  const shiftId = String(b.shiftId ?? "").trim();
  const chefId = String(b.chefId ?? "").trim();
  // Clamp the score from untrusted input — internal-only, never store NaN/out-of-range.
  const rawScore = Number(b.matchScore);
  const matchScore = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, rawScore)) : undefined;
  if (!shiftId || !chefId) {
    return NextResponse.json({ ok: false, message: "shiftId/chefId ontbreekt." }, { status: 400 });
  }

  try {
    const res = await proposePlacement(shiftId, chefId, { proposedBy: session.user.id, matchScore });
    if (res.status === "blocked") {
      const next = reasonHelps(res.blockers)
        ? " Kan het toch? Ga verder op de dienstpagina en geef daar een reden."
        : shiftIsOff(res.blockers)
          ? ""
          : " Een reden helpt hier niet: kies een andere chef, of andere tijden voor de dienst.";
      return NextResponse.json({ ok: false, message: `Niet voorgesteld: ${res.blockers.join("; ")}.${next}` });
    }
    if (res.status === "already_proposed") {
      return NextResponse.json({ ok: true, message: "Was al voorgesteld." });
    }
    const letOp = res.warnings.length > 0 ? ` Let op: ${res.warnings.join("; ")}.` : "";
    return NextResponse.json({ ok: true, message: `Voorgesteld — de chef krijgt de aanvraag.${letOp}` });
  } catch (e) {
    console.error("[ai/shortlist/propose]", e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: false, message: "Kon niet voorstellen — probeer het via de dienst." }, { status: 500 });
  }
}
