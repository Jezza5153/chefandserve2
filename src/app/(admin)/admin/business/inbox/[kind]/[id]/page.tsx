import { and, eq, inArray } from "drizzle-orm";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { requestStatusNextStep } from "@/app/(client)/client/_components/RequestStatusBadge";
import { btnClass, btnSecondaryClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { db } from "@/lib/db/client";
import { recordAuditFromRequest } from "@/lib/audit";
import {
  chefs,
  chefSubmissions,
  clients,
  clientSubmissions,
  shifts,
} from "@/lib/db/schema";
import {
  convertChefSubmission,
  convertClientSubmission,
  differences,
  isOpen,
  loadSubmission,
  matchesFor,
  OPEN,
  REFUSED,
} from "@/lib/domain/conversions";
import { mayKnow, mayOpen, pageOf } from "@/lib/domain/new-people";
import { originText, sourceText } from "@/lib/domain/origin-label";
import { requestDetailRows } from "@/lib/domain/portal-request-details";
import { requestRoleLabel } from "@/lib/domain/request-role";
import { asksMoreDays, tellRequestPickedUp, whyNoShift } from "@/lib/domain/request-to-shift";
import { formatDutchDateTime, formatDutchStamp } from "@/lib/dutch-time";
import { isErasedResubmission } from "@/lib/domain/privacy-subject";
import { formatSegment } from "@/lib/labels";
import { effectivePermissionKeys, requirePermission } from "@/lib/permissions";

import { AddOrLink } from "./AddOrLink";

export const metadata = { title: "Aanmelding" };

type Params = { kind: "chef" | "client"; id: string };

/** What the last button did. */
const FLASH: Record<string, { tone: "ok" | "todo" | "err"; msg: string }> = {
  fulfilled: { tone: "ok", msg: "✓ Aanvraag gemarkeerd als opgepakt. De klant heeft een melding in het portaal gekregen." },
  "fulfilled-untold": {
    tone: "todo",
    msg: "Aanvraag gemarkeerd als opgepakt. De klant heeft geen bericht gekregen: bel of mail zelf.",
  },
  "added-chef": { tone: "ok", msg: "Chef toegevoegd. Er is geen bericht verstuurd en inloggen kan nog niet." },
  "added-client": { tone: "ok", msg: "Klant toegevoegd. Er is geen bericht verstuurd en inloggen kan nog niet." },
  linked: { tone: "ok", msg: "Gekoppeld. In het profiel is niets veranderd en er is geen bericht verstuurd." },
  already: { tone: "ok", msg: "Dit was al verwerkt. Er is niets veranderd. Hieronder staat het profiel." },
  duplicate: { tone: "ok", msg: "Op dubbel gezet. Er is geen bericht verstuurd." },
  "bad-shift": { tone: "err", msg: "Die dienst bestaat niet of hoort niet bij deze klant." },
  stale: { tone: "err", msg: REFUSED.handled },
  known_client: { tone: "err", msg: REFUSED.known_client },
  changed: { tone: "err", msg: REFUSED.changed },
  same: { tone: "err", msg: "Er is niets toegevoegd: er is intussen iemand bijgekomen die hierop lijkt. Kijk opnieuw." },
};

export default async function InboxDetailPage({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<{ ok?: string; err?: string }>;
}) {
  const rights = await effectivePermissionKeys(await requirePermission("inbox", "triage"));
  const { kind, id } = await params;
  const sp = await searchParams;
  const flash = FLASH[String(sp.err ?? sp.ok ?? "")] ?? null;

  if (kind !== "chef" && kind !== "client") notFound();

  const submission = await loadSubmission(kind, id);
  if (!submission) notFound();
  const { row } = submission;

  /* ----- who this is, or could be --------------------------------------- */
  const known = submission.kind === "client" ? submission.row.clientId : null;
  const same = await matchesFor(submission, rights);
  const unlike = await differences(
    submission,
    same.filter((match) => match.href).map((match) => match.id),
  );
  // Who asked comes first: the shift has to land with the client who can see it in the portal.
  const profileId =
    submission.kind === "chef" ? submission.row.convertedToChefId : (known ?? submission.row.convertedToClientId);
  const profile = profileId ? await loadProfile(kind, profileId) : null;
  const shiftId = submission.kind === "client" ? submission.row.convertedToShiftId : null;
  const makesShift =
    kind === "client" && !shiftId && (isOpen(row) || row.status === "converted") && rights.has("shifts.write");
  /** With this one the form starts with what the client asked, and saving settles the request. */
  const fromRequest = submission.kind === "client" && whyNoShift(submission.row) === null;
  const moreDays = submission.kind === "client" && asksMoreDays(submission.row);

  /* ----- structured fields shown in the detail page ----- */
  const fields: Array<{ label: string; value: string | null | undefined }> =
    kind === "chef"
      ? [
          { label: "Naam", value: (row as typeof chefSubmissions.$inferSelect).fullName },
          { label: "E-mail", value: row.email },
          { label: "Telefoon", value: row.phone },
          {
            label: "Rol(len)",
            value: (row as typeof chefSubmissions.$inferSelect).rolesRequested,
          },
          {
            label: "Jaren ervaring",
            value:
              (row as typeof chefSubmissions.$inferSelect).yearsExperience !== null
                ? String(
                    (row as typeof chefSubmissions.$inferSelect).yearsExperience,
                  )
                : null,
          },
          {
            label: "Locatie-voorkeur",
            value:
              (row as typeof chefSubmissions.$inferSelect).locationPreference,
          },
          { label: "Notities", value: row.notes },
        ]
      : [
          {
            label: "Bedrijf",
            value: (row as typeof clientSubmissions.$inferSelect).companyName,
          },
          {
            label: "Contactpersoon",
            value: (row as typeof clientSubmissions.$inferSelect).contactName,
          },
          { label: "E-mail", value: row.email },
          { label: "Telefoon", value: row.phone },
          {
            label: "Rol gevraagd",
            value: (row as typeof clientSubmissions.$inferSelect).roleRequested
              ? requestRoleLabel((row as typeof clientSubmissions.$inferSelect).roleRequested)
              : null,
          },
          {
            label: "Segment",
            value: formatSegment((row as typeof clientSubmissions.$inferSelect).segment),
          },
          {
            label: "Datum nodig",
            value: (row as typeof clientSubmissions.$inferSelect).dateNeeded,
          },
          {
            label: "Aantal personen",
            value:
              (row as typeof clientSubmissions.$inferSelect).headcount !== null
                ? String(
                    (row as typeof clientSubmissions.$inferSelect).headcount,
                  )
                : null,
          },
          {
            label: "Locatie",
            value: (row as typeof clientSubmissions.$inferSelect).location,
          },
          ...requestDetailRows(row.rawPayload),
          { label: "Notities", value: row.notes },
        ];
  const cameFrom = originText(row.origin);
  if (cameFrom) fields.push({ label: "Kwam binnen via", value: cameFrom });

  /* ----- server actions ----------------------------------- */
  async function markTriaged() {
    "use server";
    const session = await requirePermission("inbox", "triage");
    const table = kind === "chef" ? chefSubmissions : clientSubmissions;
    const [moved] = await db
      .update(table)
      .set({ status: "triaged", triagedAt: new Date(), triagedBy: session.user.id, updatedAt: new Date() })
      .where(and(eq(table.id, id), eq(table.status, "new")))
      .returning({ id: table.id });
    if (!moved) redirect(`/admin/business/inbox/${kind}/${id}?err=stale`);
    await recordAuditFromRequest({
      userId: session.user.id,
      action: "intake.triaged",
      resource: `${kind}_submission`,
      resourceId: id,
    });
    redirect(`/admin/business/inbox/${kind}/${id}`);
  }

  async function markRejected(formData: FormData) {
    "use server";
    const session = await requirePermission("inbox", "triage");
    const reason = (formData.get("reason") as string | null)?.trim() || null;
    const table = kind === "chef" ? chefSubmissions : clientSubmissions;
    const [moved] = await db
      .update(table)
      .set({
        status: "rejected",
        rejectedReason: reason,
        triagedAt: new Date(),
        triagedBy: session.user.id,
        updatedAt: new Date(),
      })
      .where(and(eq(table.id, id), inArray(table.status, OPEN)))
      .returning({ id: table.id });
    if (!moved) redirect(`/admin/business/inbox/${kind}/${id}?err=stale`);
    await recordAuditFromRequest({
      userId: session.user.id,
      action: "intake.rejected",
      resource: `${kind}_submission`,
      resourceId: id,
      after: { reason },
    });
    redirect("/admin/business/inbox");
  }

  // The same request or application as another one. What stands in `rejectedReason` stays: it can say
  // that this person was erased and came back.
  async function markDuplicate() {
    "use server";
    const session = await requirePermission("inbox", "triage");
    const table = kind === "chef" ? chefSubmissions : clientSubmissions;
    const [moved] = await db
      .update(table)
      .set({ status: "duplicate", triagedAt: new Date(), triagedBy: session.user.id, updatedAt: new Date() })
      .where(and(eq(table.id, id), inArray(table.status, OPEN)))
      .returning({ id: table.id });
    if (!moved) redirect(`/admin/business/inbox/${kind}/${id}?err=stale`);
    await recordAuditFromRequest({
      userId: session.user.id,
      action: "intake.duplicate",
      resource: `${kind}_submission`,
      resourceId: id,
    });
    redirect(`/admin/business/inbox/${kind}/${id}?ok=duplicate`);
  }

  async function convert(formData: FormData) {
    "use server";
    const session = await requirePermission("inbox", "triage");
    const rights = await effectivePermissionKeys(session);
    const done = await (kind === "chef" ? convertChefSubmission : convertClientSubmission)(id, {
      userId: session.user.id,
      rights,
      via: "office",
      linkTo: String(formData.get("linkTo") ?? "") || undefined,
      seen: formData.getAll("seen").map(String),
    });
    const here = `/admin/business/inbox/${kind}/${id}`;
    if (!done.ok) redirect(`${here}?err=${done.reason === "handled" || done.reason === "gone" ? "stale" : done.reason}`);
    if (done.how !== "created") redirect(`${here}?ok=${done.how}`);
    redirect(mayOpen(kind, rights) ? pageOf(kind, done.id) : `${here}?ok=added-${kind}`);
  }

  // K3: a portal request from an EXISTING klant doesn't need a new client record —
  // the office just makes a shift for it. Mark the submission opgepakt (+ optionally
  // link the shift) so the klant's "Mijn aanvragen" resolves instead of sitting at
  // 'triaged' forever. Atomic status advance; reject 0 rows (stale).
  async function markFulfilledByShift(formData: FormData) {
    "use server";
    const session = await requirePermission("inbox", "triage");
    const shiftIdRaw = String(formData.get("shiftId") ?? "").trim();

    const [sub] = await db
      .select({ clientId: clientSubmissions.clientId })
      .from(clientSubmissions)
      .where(eq(clientSubmissions.id, id))
      .limit(1);
    if (!sub) redirect(`/admin/business/inbox/client/${id}?err=gone`);

    // If a shift id is supplied, it must exist and belong to this klant.
    let linkedShiftId: string | null = null;
    if (shiftIdRaw) {
      const [s] = await db
        .select({ id: shifts.id, clientId: shifts.clientId })
        .from(shifts)
        .where(eq(shifts.id, shiftIdRaw))
        .limit(1);
      if (!s || (sub!.clientId && s.clientId !== sub!.clientId)) {
        redirect(`/admin/business/inbox/client/${id}?err=bad-shift`);
      }
      linkedShiftId = s.id;
    }

    const flipped = await db
      .update(clientSubmissions)
      .set({
        status: "converted",
        convertedToShiftId: linkedShiftId,
        triagedAt: new Date(),
        triagedBy: session.user.id,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(clientSubmissions.id, id),
          inArray(clientSubmissions.status, OPEN),
        ),
      )
      .returning({ id: clientSubmissions.id });
    if (flipped.length === 0) redirect(`/admin/business/inbox/client/${id}?err=stale`);

    await recordAuditFromRequest({
      userId: session.user.id,
      action: "intake.fulfilled_by_shift",
      resource: "client_submission",
      resourceId: id,
      after: { shiftId: linkedShiftId },
    });

    // Tell the klant their request is picked up (best-effort — never blocks the flip).
    const told = sub!.clientId ? (await tellRequestPickedUp(id, sub!.clientId, linkedShiftId)) === null : false;

    redirect(`/admin/business/inbox/client/${id}?ok=${told ? "fulfilled" : "fulfilled-untold"}`);
  }

  /* ----- view -------------------------------------------------------- */
  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <Link
          href="/admin/business/inbox"
          className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline"
        >
          ← Terug naar inbox
        </Link>
      </div>

      {flash ? (
        <p
          className={`mb-6 rounded border px-4 py-2 text-sm ${
            flash.tone === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : flash.tone === "todo"
                ? "border-amber-300 bg-amber-50 text-amber-900"
                : "border-burgundy/30 bg-burgundy/5 text-burgundy"
          }`}
        >
          {flash.msg}
        </p>
      ) : null}

      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            {kind === "chef" ? "Chef-aanmelding" : "Klant-aanvraag"}
          </p>
          <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">
            {kind === "chef"
              ? (row as typeof chefSubmissions.$inferSelect).fullName ?? "(naamloos)"
              : (row as typeof clientSubmissions.$inferSelect).companyName ??
                (row as typeof clientSubmissions.$inferSelect).contactName ??
                "(naamloos)"}
          </h1>
          <p className="mt-1 text-xs text-ink-500">
            Ontvangen{" "}
            {formatDutchDateTime(row.createdAt, { dateStyle: "short" })}{" "}
            · via {sourceText(row.source)}
            {row.triagedAt &&
              row.status !== "cancelled_by_client" &&
              ` · ${isOpen(row) ? "in behandeling sinds" : "afgehandeld op"} ${formatDutchStamp(row.triagedAt)}`}
          </p>
        </div>
        <StatusBadge status={row.status} />
      </div>

      {profile && profileId ? (
        <p className="mt-6 rounded-lg border border-ink-200 bg-white px-5 py-3 text-sm text-ink-700">
          {known ? "Aangevraagd door klant" : `Hoort bij ${kind === "chef" ? "chef" : "klant"}`}{" "}
          {mayOpen(kind, rights) && !profile.gone ? (
            <Link href={pageOf(kind, profileId)} className="text-burgundy underline-offset-4 hover:underline">
              {profile.name}
            </Link>
          ) : (
            <strong>{mayKnow(kind, rights) ? profile.name : "(je mag dit profiel niet bekijken)"}</strong>
          )}
          {profile.gone ? " (verwijderd)" : null}.{" "}
          {makesShift && !profile.gone && !fromRequest ? (
            <Link
              href={`/admin/business/shifts/new?clientId=${profileId}`}
              className="text-burgundy underline-offset-4 hover:underline"
            >
              Maak een dienst voor deze klant
            </Link>
          ) : null}
          {makesShift && !profile.gone && moreDays
            ? " De klant vraagt meer dagen. Maak per dag zelf een dienst, en markeer de aanvraag daarna als opgepakt."
            : null}
          {shiftId ? (
            <Link href={`/admin/business/shifts/${shiftId}`} className="text-burgundy underline-offset-4 hover:underline">
              Open de dienst
            </Link>
          ) : null}
        </p>
      ) : null}

      {/* AVG: quarantined re-import from an erased subject — needs human review */}
      {isErasedResubmission(row.rejectedReason) && (
        <div className="mt-6 rounded-lg border border-red-300 bg-red-50/70 p-5">
          <p className="font-ui text-[11px] uppercase tracking-[0.18em] text-red-700">
            Review vereist — gewiste persoon heeft opnieuw ingediend
          </p>
          <p className="mt-2 text-sm text-ink-700">
            Dit e-mailadres is eerder gewist op verzoek (AVG art. 17). Deze
            aanmelding is <strong>niet</strong> automatisch verwerkt. Beoordeel
            handmatig of dit een nieuwe, rechtmatige relatie is — leg pas
            gegevens vast (toevoegen) met een geldige grondslag en verse
            toestemming; wijs anders af.
          </p>
        </div>
      )}

      {/* Structured fields */}
      <dl className="mt-8 grid gap-4 rounded-lg border border-ink-200 bg-white p-6 md:grid-cols-2">
        {fields.map((f) => (
          <div key={f.label}>
            <dt className="font-ui text-[10px] uppercase tracking-[0.2em] text-ink-500">
              {f.label}
            </dt>
            <dd className="mt-1 text-sm text-ink-900">
              {f.value || <span className="text-ink-500">—</span>}
            </dd>
          </div>
        ))}
      </dl>

      {isOpen(row) && !known ? <AddOrLink kind={kind} same={same} unlike={unlike} convert={convert} /> : null}

      {makesShift && fromRequest && !profile?.gone ? (
        <section className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ink-200 bg-white p-5">
          <p className="text-sm text-ink-700">
            De dienst staat klaar met wat de klant vroeg. Na het opslaan is de aanvraag verwerkt.
          </p>
          <Link href={`/admin/business/shifts/new?clientId=${known}&aanvraag=${id}`} className={btnClass}>
            Maak dienst
          </Link>
        </section>
      ) : null}

      {/* Actions */}
      {isOpen(row) && (
        <section className="mt-4 grid gap-3 md:grid-cols-2">
          {row.status === "new" && (
            <form action={markTriaged}>
              <button
                type="submit"
                className="w-full rounded-full border border-ink-200 bg-white px-5 py-2.5 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-ink-900 transition-colors hover:border-burgundy hover:text-burgundy"
              >
                Markeer in behandeling
              </button>
            </form>
          )}

          <form action={markRejected}>
            <div className="flex gap-2">
              <input
                type="text"
                name="reason"
                placeholder="Reden (optioneel)"
                className="flex-1 rounded border border-ink-200 bg-white px-3 py-2 text-sm placeholder-ink-500 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
              />
              <button
                type="submit"
                className="rounded-full border border-ink-200 bg-white px-4 py-2 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-ink-700 transition-colors hover:border-red-300 hover:text-red-700"
              >
                Afwijzen
              </button>
            </div>
          </form>

          <form
            action={markDuplicate}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ink-200 bg-white p-5 md:col-span-2"
          >
            <p className="min-w-0 flex-1 text-sm text-ink-700">
              Staat deze {kind === "chef" ? "aanmelding" : "aanvraag"} er al een keer? Zet deze dan op dubbel. Er gaat
              geen bericht uit en er wordt niets samengevoegd: verwerk alleen de andere.
              {known ? ` De klant leest in het portaal: "${requestStatusNextStep("duplicate")}"` : null}
            </p>
            <SubmitButton className={btnSecondaryClass}>Dubbel</SubmitButton>
          </form>
        </section>
      )}

      {/* K3: resolve a portal request without minting a new client — the klant
          already exists; the office just made (or will make) a shift for it.
          Advances the submission to 'converted' + optionally links the shift so
          the klant's "Mijn aanvragen" shows "Omgezet naar dienst". */}
      {kind === "client" && isOpen(row) && (
        <section className="mt-4 rounded-lg border border-ink-200 bg-white p-5">
          <h2 className="font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy">
            Aanvraag opgepakt?
          </h2>
          <p className="mt-1 text-sm text-ink-700">
            Staat de dienst er al? Plak dan het dienst-ID. De klant ziet in het portaal
            &ldquo;Omgezet naar dienst&rdquo;. Zonder dienst-ID leest de klant alleen dat de aanvraag is opgepakt.
          </p>
          <form action={markFulfilledByShift} className="mt-3 flex flex-wrap gap-2">
            <input
              type="text"
              name="shiftId"
              placeholder="Dienst-ID (optioneel)"
              className="flex-1 rounded border border-ink-200 bg-white px-3 py-2 text-sm placeholder-ink-500 focus:border-burgundy focus:outline-none focus:ring-1 focus:ring-burgundy"
            />
            <button
              type="submit"
              className="rounded-full bg-burgundy px-5 py-2 font-ui text-[11px] font-medium uppercase tracking-[0.18em] text-white transition-colors hover:bg-burgundy-900"
            >
              Markeer opgepakt
            </button>
          </form>
        </section>
      )}

      {/* Raw payload (collapsible) */}
      <details className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
        <summary className="cursor-pointer font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy hover:underline">
          Alles wat er is ingestuurd
        </summary>
        <pre className="mt-4 max-h-96 overflow-auto rounded bg-bg-gray p-4 text-[11px] leading-relaxed text-ink-700">
          {JSON.stringify(row.rawPayload, null, 2)}
        </pre>
      </details>
    </div>
  );
}

async function loadProfile(kind: Params["kind"], id: string) {
  const [row] =
    kind === "chef"
      ? await db.select({ name: chefs.fullName, deletedAt: chefs.deletedAt }).from(chefs).where(eq(chefs.id, id)).limit(1)
      : await db
          .select({ name: clients.companyName, deletedAt: clients.deletedAt })
          .from(clients)
          .where(eq(clients.id, id))
          .limit(1);
  return row ? { name: row.name, gone: row.deletedAt !== null } : null;
}

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "new"
      ? "bg-amber-100 text-amber-700"
      : status === "triaged"
        ? "bg-blue-100 text-blue-700"
        : status === "converted"
          ? "bg-emerald-100 text-emerald-700"
          : status === "rejected"
            ? "bg-red-100 text-red-700"
            : "bg-bg-gray text-ink-500";
  const LABELS: Record<string, string> = {
    new: "Nieuw",
    triaged: "In behandeling",
    converted: "Geconverteerd",
    rejected: "Afgewezen",
    duplicate: "Dubbel",
    cancelled_by_client: "Ingetrokken door klant",
  };
  const label = LABELS[status] ?? status;
  return (
    <span
      className={`rounded-full px-3 py-1 font-ui text-[10px] font-medium uppercase tracking-wider ${tone}`}
    >
      {label}
    </span>
  );
}
