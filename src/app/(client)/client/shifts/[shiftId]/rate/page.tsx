/**
 * /client/shifts/[shiftId]/rate — klant gives feedback on the chef (PR-KLANT-5).
 *
 * Feedback is INTERNAL-ONLY (visible to Chef & Serve). One rating per
 * placement (ratings.placement_id UNIQUE → double-submit guarded). Rateable
 * once the placement is completed.
 */

import { and, desc, eq, inArray } from "drizzle-orm";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { RatingForm } from "./RatingForm";
import { CallOffice } from "@/components/CallOffice";
import { db } from "@/lib/db/client";
import { chefs, clients, placements, shifts } from "@/lib/db/schema";
import { submitRating } from "@/lib/domain/ratings";
import { createLowRatingFollowUp } from "@/lib/domain/rating-follow-up";
import { goTo } from "@/lib/go-to";
import { requireAuth } from "@/lib/permissions";

export const metadata = { title: "Feedback", robots: { index: false } };
export const dynamic = "force-dynamic";

async function getOwnClient(userId: string) {
  const [c] = await db
    .select({ id: clients.id, companyName: clients.companyName })
    .from(clients)
    .where(eq(clients.userId, userId))
    .limit(1);
  return c ?? null;
}

export default async function RateShiftPage({
  params,
  searchParams,
}: {
  params: Promise<{ shiftId: string }>;
  searchParams: Promise<{ err?: string }>;
}) {
  const session = await requireAuth();
  const { shiftId } = await params;
  const sp = await searchParams;
  const client = await getOwnClient(session.user.id);
  if (!client) redirect("/client");

  const [shift] = await db
    .select()
    .from(shifts)
    .where(eq(shifts.id, shiftId))
    .limit(1);
  if (!shift || shift.clientId !== client.id) notFound();

  // The placement to rate: a completed placement on this shift.
  const [placement] = await db
    .select({ id: placements.id, chefId: placements.chefId, chefName: chefs.fullName })
    .from(placements)
    .innerJoin(chefs, eq(chefs.id, placements.chefId))
    .where(
      and(
        eq(placements.shiftId, shiftId),
        inArray(placements.status, ["completed", "confirmed"]),
      ),
    )
    .orderBy(desc(placements.confirmedAt))
    .limit(1);

  async function submitRatingAction(formData: FormData) {
    "use server";
    const s = await requireAuth();
    const c = await getOwnClient(s.user.id);
    if (!c) goTo("/client");
    const placementId = String(formData.get("placementId") ?? "");
    const stars = Number(formData.get("stars") ?? 0);
    const tags = formData.getAll("tags").map((t) => String(t));
    const comment = String(formData.get("comment") ?? "");
    const res = await submitRating({
      placementId,
      clientId: c.id,
      createdBy: s.user.id,
      stars,
      tags,
      comment,
    });
    if (!res.ok) goTo(`/client/shifts/${shiftId}/rate?err=${res.error}`);

    // RATING-LOOP: close the moment. A delighted klant gets the one-tap "vaste
    // favoriet" offer (the matcher's favourite tiering is live); a disappointed one
    // creates an internal follow-up on the owner's agenda — the klant never sees
    // that (ratings are internal-only V1).
    if (stars > 0 && stars <= 3) {
      await createLowRatingFollowUp({
        clientId: c.id,
        companyName: c.companyName,
        chefId: placement?.chefId ?? null,
        chefName: placement?.chefName ?? null,
        shiftId,
        stars,
        createdBy: s.user.id,
      }).catch(() => {}); // best-effort — the rating itself is already saved
    }
    goTo(`/client/shifts/${shiftId}?ok=rated`);
  }

  return (
    <div className="mx-auto max-w-xl">
      <Link
        href={`/client/shifts/${shiftId}`}
        className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
      >
        ← Terug naar shift
      </Link>

      <h1 className="mt-2 font-serif text-3xl text-ink-900">
        Feedback geven{placement ? ` over ${placement.chefName}` : ""}
      </h1>
      <p className="mt-2 text-sm text-ink-500">
        Je feedback is alleen zichtbaar voor Chef &amp; Serve. We gebruiken het
        om volgende matches beter te maken.
      </p>

      {sp.err === "already_rated" ? (
        <p role="status" className="mt-6 rounded border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Je hebt al feedback gegeven voor deze shift. Bedankt!
        </p>
      ) : sp.err ? (
        <p role="alert" className="mt-6 rounded border border-burgundy/30 bg-burgundy/5 px-4 py-3 text-sm text-burgundy">
          {sp.err === "invalid" ? (
            "Je feedback is niet verstuurd. Kies eerst een aantal sterren."
          ) : (
            <>
              Je feedback is niet verstuurd. Probeer het opnieuw. Lukt het niet? <CallOffice />
            </>
          )}
        </p>
      ) : null}

      {!placement ? (
        <p className="mt-6 rounded-lg border border-ink-200 bg-bg-gray p-6 text-sm text-ink-500">
          Deze shift is nog niet afgerond. Je kunt feedback geven zodra de chef
          de shift heeft gewerkt.
        </p>
      ) : sp.err === "already_rated" ? null : (
        <RatingForm
          placementId={placement.id}
          chefName={placement.chefName}
          action={submitRatingAction}
        />
      )}
    </div>
  );
}
