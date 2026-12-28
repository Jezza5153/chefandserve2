/**
 * /chef/documenten — CHEF-PR7. The chef's own document area: contract, loonstroken,
 * jaaropgave, ID, certificaten. View + download (short-lived presigned R2 URLs) +
 * upload + delete of an own document the office has not approved. Expiry is surfaced ("verloopt binnenkort") off the existing
 * document-expiry signals. Auth IS the lookup (session.user.id → chefs.userId).
 */
import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";

import { CallOffice } from "@/components/CallOffice";
import { btnClass } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { db } from "@/lib/db/client";
import { chefs } from "@/lib/db/schema";
import {
  countArrivedFiles,
  deleteOwnChefDocument,
  listChefDocuments,
  replacedByNewer,
  requestChefDocumentUpload,
} from "@/lib/domain/chef-documents";
import { needsCheck, paperState, REFUSALS } from "@/lib/domain/chef-papers";
import { amsterdamDayKey, daysBetweenKeys, formatDutchDay } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { goTo } from "@/lib/go-to";
import { getI18n } from "@/lib/i18n/server";
import { fill, INTL_TAG } from "@/lib/i18n/locales";
import { type Dict } from "@/lib/i18n/get-dict";
import { requireAuth } from "@/lib/permissions";
import { uploadProblem } from "@/lib/upload-problem";

import { ChefDocUploader } from "./ChefDocUploader";
import { UPLOAD_KINDS } from "./upload-kinds";

export const metadata = { title: "Mijn documenten", robots: { index: false } };
export const dynamic = "force-dynamic";

const LABEL = "font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy";

/** Server action passed to the client uploader (binds chef from session). */
async function requestUpload(
  type: string,
  args: { filename: string; mimeType: string; sizeBytes: number },
) {
  "use server";
  const session = await requireAuth();
  const { dict: t } = await getI18n();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  if (!chef) return { ok: false as const, error: t.common.noChefProfile };
  const problem = uploadProblem(args, t);
  if (problem) return { ok: false as const, error: problem };
  const res = await requestChefDocumentUpload({
    chefId: chef.id,
    type: UPLOAD_KINDS.find((kind) => kind === type) ?? "other",
    filename: args.filename,
    mimeType: args.mimeType,
    sizeBytes: args.sizeBytes,
    uploadedBy: session.user.id,
  });
  return res.ok
    ? { ok: true as const, uploadUrl: res.uploadUrl, documentId: res.documentId }
    : { ok: false as const, error: t.upload.unavailable };
}

async function deleteDoc(formData: FormData) {
  "use server";
  const session = await requireAuth();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  const documentId = String(formData.get("documentId") ?? "");
  if (!chef || !documentId) return;
  const res = await deleteOwnChefDocument({ documentId, chefId: chef.id, actingUserId: session.user.id });
  goTo(`/chef/documenten?${res.ok ? "ok=deleted" : `error=${res.reason}`}`);
}

/** The reason as the office gave it: one of its choices, with or without a text of its own after it. */
function reasonIn(t: Dict, reason: string): string {
  const words = t.documenten.refusals;
  const chosen = (Object.keys(words) as (keyof typeof words)[]).find((key) => reason.startsWith(`${REFUSALS[key]}.`));
  return chosen ? words[chosen] + reason.slice(REFUSALS[chosen].length) : reason;
}

function expiryNote(
  expiresAt: Date | null,
  t: Dict,
): { text: string; cls: string } | null {
  if (!expiresAt) return null;
  const days = daysBetweenKeys(amsterdamDayKey(new Date()), amsterdamDayKey(expiresAt));
  if (days < 0) return { text: t.documenten.expired, cls: "text-burgundy" };
  if (days <= 30)
    return {
      text: fill(t.documenten.expiresIn, {
        days,
        unit: days === 1 ? t.documenten.dayOne : t.documenten.dayMany,
      }),
      cls: "text-amber-700",
    };
  return null;
}

export default async function ChefDocumentenPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const sp = await searchParams;
  const session = await requireAuth("/chef/documenten");
  const { locale, dict: t } = await getI18n();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  if (!chef) notFound();
  await countArrivedFiles(chef.id);
  const docs = await listChefDocuments(chef.id);
  // Until chefs hear about their documents they only see that one is approved, and when it runs out.
  const showsState = env.DOCUMENT_CHEF_MESSAGES_ENABLED === "true";
  const today = amsterdamDayKey(new Date());
  /** The same rule as `deleteOwnChefDocument`, which decides. */
  const mayDelete = (d: (typeof docs)[number]) => d.uploadedBy === session.user.id && !d.verifiedAt;
  const reasons = t.documenten.notDeleted;
  const notDeleted = sp.error && Object.hasOwn(reasons, sp.error) ? (sp.error as keyof typeof reasons) : null;
  const day = (d: Date) =>
    formatDutchDay(d, { day: "numeric", month: "short", year: "numeric" }, INTL_TAG[locale]);

  return (
    <div className="pb-24">
      <p className={LABEL}>{t.documenten.eyebrow}</p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">{t.documenten.title}</h1>
      <p className="mt-3 max-w-prose text-sm text-ink-700">{t.documenten.intro}</p>

      {sp.ok === "deleted" ? (
        <p role="status" className="mt-4 rounded-lg border border-ink-200 bg-bg-gray/50 p-3 text-sm text-ink-900">
          {t.documenten.deleted}
        </p>
      ) : null}
      {notDeleted ? (
        <p role="alert" className="mt-4 rounded-lg border border-burgundy/30 bg-burgundy/5 p-3 text-sm text-ink-900">
          {reasons[notDeleted]} {notDeleted === "gone" ? null : <CallOffice locale={locale} />}
        </p>
      ) : null}

      {/* Upload */}
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
        <p className={LABEL}>{t.documenten.addDoc}</p>
        <div className="mt-3 max-w-md">
          <ChefDocUploader requestUpload={requestUpload} />
        </div>
      </section>

      {/* List */}
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
        <p className={LABEL}>{t.documenten.yourDocs}</p>
        {docs.length === 0 ? (
          <p className="mt-3 text-sm text-ink-500">{t.documenten.empty}</p>
        ) : (
          <ul className="mt-3 divide-y divide-ink-100">
            {docs.map((d) => {
              const exp = expiryNote(d.expiresAt, t);
              const state = showsState && (needsCheck(d.type) || d.status === "rejected") ? paperState(d, today) : null;
              return (
                <li key={d.id} className="py-3 text-sm">
                  <div>
                    <p className="break-words font-medium text-ink-900">{d.filename}</p>
                    <p className="text-xs text-ink-500">
                      {t.documenten.types[d.type as keyof Dict["documenten"]["types"]] ?? d.type} · {day(d.createdAt)}
                      {state ? (
                        <>
                          {" · "}
                          <strong className="font-medium text-ink-900">{t.documenten.state[state]}</strong>
                        </>
                      ) : d.verifiedAt ? (
                        ` · ${t.documenten.verified}`
                      ) : null}
                      {exp ? (
                        <>
                          {" · "}
                          <span className={exp.cls}>{exp.text}</span>
                        </>
                      ) : null}
                    </p>
                    {state === "refused" ? (
                      <p className="mt-1 whitespace-pre-wrap break-words text-ink-900">
                        {d.rejectionReason ? `${fill(t.documenten.refusedReason, { reason: reasonIn(t, d.rejectionReason) })} ` : ""}
                        {replacedByNewer(d.id, docs) ? t.documenten.replaced : t.documenten.refusedNext}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-start gap-x-6">
                    {d.downloadUrl ? (
                      <a
                        href={d.downloadUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-11 items-center text-burgundy underline underline-offset-4"
                      >
                        {t.documenten.view}
                      </a>
                    ) : null}
                    {mayDelete(d) ? (
                      <details>
                        <summary className="flex min-h-11 cursor-pointer items-center text-ink-700 underline underline-offset-4">
                          {t.documenten.delete}
                        </summary>
                        <form action={deleteDoc} className="pb-2">
                          <input type="hidden" name="documentId" value={d.id} />
                          <p className="text-ink-700">{t.documenten.deleteSure}</p>
                          <SubmitButton busyText={t.common.busy} className={`${btnClass} mt-2`}>
                            {t.documenten.deleteYes}
                          </SubmitButton>
                        </form>
                      </details>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {docs.some((d) => !mayDelete(d)) ? (
          <p className="mt-3 text-sm text-ink-700">
            {t.documenten.locked} <CallOffice locale={locale} />
          </p>
        ) : null}
      </section>
    </div>
  );
}
