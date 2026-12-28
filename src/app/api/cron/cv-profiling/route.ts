/**
 * GET /api/cron/cv-profiling — nightly CV → profile-suggestion sweep (CV-AI-1).
 *
 * For every chef with an uploaded CV, extract structured profile fields and stage
 * them as pending suggestions for owner/chef review (the same path the
 * chefs.enrich_from_cv tool uses). The planner/owner reviews; nothing is applied.
 *
 * Idempotent: a CV is read once, and one that keeps failing is left alone after a few
 * tries. writeCvSuggestions skips fields already decided for the same CV version
 * (sourceHash) and supersedes stale pending rows, so re-fires are harmless.
 * Dark-launched: no-op unless CV_AI_PROFILING_ENABLED=true. Bounded to MAX_CHEFS per
 * run (model rate + maxDuration). Auth: Bearer CRON_SECRET.
 */
import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { aiEnabled, cvProfilingEnabled } from "@/lib/ai/config";
import { aiReady } from "@/lib/ai/read-model/assistant-ready";
import { chefsWithNewCv, countFailedCv, extractChefProfileFromCv } from "@/lib/ai/read-model/chef-cv-extract";
import { writeCvSuggestions } from "@/lib/domain/profile-suggestions";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_CHEFS = 40;

function authorized(req: Request): boolean {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request): Promise<Response> {
  if (!env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "CRON_SECRET not configured" }, { status: 503 });
  }
  if (!authorized(req)) return new NextResponse("Unauthorized", { status: 401 });
  if (!cvProfilingEnabled()) {
    return NextResponse.json({ ok: true, skipped: "disabled" }, { status: 200 });
  }
  if (!aiEnabled()) return NextResponse.json({ ok: true, skipped: "de assistent staat uit" }, { status: 200 });
  const start = await aiReady();
  if (!start.ready) return NextResponse.json({ ok: false, error: start.detail }, { status: 503 });

  const chefIds = await chefsWithNewCv(MAX_CHEFS);

  let withCv = 0;
  let suggested = 0;
  let failed = 0;
  for (const chefId of chefIds) {
    try {
      const extract = await extractChefProfileFromCv(chefId);
      if (!extract.ok) {
        if (extract.reason !== "failed") continue;
        failed++;
        // The model stopped halfway: then the rest gets nothing either.
        const state = await aiReady();
        if (state.ready) continue;
        return NextResponse.json({ ok: false, error: state.detail, suggestionsWritten: suggested }, { status: 502 });
      }
      withCv++;
      const { written } = await writeCvSuggestions(chefId, extract, null).catch(async (err: unknown) => {
        // The answer was paid for and is lost, so this was a try too.
        await countFailedCv(chefId, extract.documentId);
        throw err;
      });
      suggested += written;
    } catch {
      // one chef's bad CV must never wedge the sweep
      failed++;
    }
  }

  if (failed > 0 && failed === chefIds.length) {
    return NextResponse.json({ ok: false, error: `geen van de ${failed} cv's kon worden verwerkt` }, { status: 500 });
  }
  return NextResponse.json(
    { ok: true, scanned: chefIds.length, failed, withReadableCv: withCv, suggestionsWritten: suggested },
    { status: 200 },
  );
}
