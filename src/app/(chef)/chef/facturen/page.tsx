/**
 * /chef/facturen — CHEF-PR7 ZZP self-billing. A freelance chef invoices Chef &
 * Serve for shifts worked: see what's goedgekeurd-en-klaar-om-te-factureren (the
 * hours nobody paid yet), submit an invoice (amount + period + optional PDF), and
 * track status. Payroll chefs don't self-invoice → they see a short note.
 * Auth IS the lookup (session → chefs.userId).
 */
import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass, fieldClass, MoneyInput } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { db } from "@/lib/db/client";
import { chefs } from "@/lib/db/schema";
import { createChefInvoice, listChefInvoices, sendsInvoices } from "@/lib/domain/chef-invoices";
import { correctionsAreTold } from "@/lib/domain/hours-corrections";
import { openHours } from "@/lib/domain/payroll";
import { parseEuroCents } from "@/lib/euro";
import { goTo } from "@/lib/go-to";
import { formatEuro } from "@/lib/hours-labels";
import { getI18n } from "@/lib/i18n/server";
import { fill } from "@/lib/i18n/locales";
import { type Dict } from "@/lib/i18n/get-dict";
import { requireAuth } from "@/lib/permissions";
import { chefInvoiceKey, getUploadUrl, r2IsConfigured } from "@/lib/r2";
import { uploadProblem } from "@/lib/upload-problem";

import { InvoiceUploadField } from "./InvoiceUploadField";

export const metadata = { title: "Facturen", robots: { index: false } };
export const dynamic = "force-dynamic";

const LABEL = "font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy";

function statusChip(status: string, t: Dict): { label: string; cls: string } {
  switch (status) {
    case "paid":
      return { label: t.status.paid, cls: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    case "approved":
      return { label: t.status.approved, cls: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    case "submitted":
      return { label: t.status.pending, cls: "bg-amber-50 text-amber-700 border-amber-200" };
    case "rejected":
      return { label: t.status.rejected, cls: "bg-burgundy/10 text-burgundy border-burgundy/20" };
    default:
      return { label: t.status.concept, cls: "bg-ink-100 text-ink-500 border-ink-200" };
  }
}

/** What this chef can put on an invoice now: approved hours that are on no invoice and in no payroll batch. */
async function readyToInvoice(chefId: string) {
  const { hours } = await openHours({ chefId });
  // Until chefs hear of a correction, they read the amount that was approved, as on their other pages.
  const told = correctionsAreTold();
  return {
    count: hours.length,
    amountCents: hours.reduce((sum, h) => sum + (told ? h.chefCents : h.approved.chefCents), 0),
  };
}

/** Why the domain refused an invoice, in the language of the chef. */
function refused(reason: string | undefined, t: Dict): string {
  if (reason === "not-zzp") return t.invoices.nonZzpBody;
  if (reason === "bad-amount") return t.common.amountZero;
  if (reason === "amount-too-large") return t.common.amountTooHigh;
  return t.common.amountError;
}

async function submitInvoice(_previous: string | null, formData: FormData): Promise<string | null> {
  "use server";
  const session = await requireAuth();
  const { dict: t } = await getI18n();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  if (!chef) return t.common.noChefProfile;
  if (!sendsInvoices(chef.employmentType)) return t.invoices.nonZzpBody;
  const amount = parseEuroCents(formData.get("amountEuro"));
  if (amount.error) return t.common.amountProblem[amount.error];
  const res = await createChefInvoice({
    chefId: chef.id,
    actorUserId: session.user.id,
    amountCents: amount.cents ?? 0,
    periodFrom: String(formData.get("periodFrom") ?? "") || null,
    periodTo: String(formData.get("periodTo") ?? "") || null,
    reference: String(formData.get("reference") ?? ""),
    note: String(formData.get("note") ?? ""),
    invoiceR2Key: String(formData.get("invoiceR2Key") ?? "") || null,
  });
  if (!res.ok) return refused(res.reason, t);
  goTo("/chef/facturen?ok=submitted");
}

async function requestInvoiceUpload(args: {
  filename: string;
  mimeType: string;
  sizeBytes: number;
}): Promise<{ ok: true; uploadUrl: string; documentId: string } | { ok: false; error: string }> {
  "use server";
  const session = await requireAuth();
  const { dict: t } = await getI18n();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  if (!chef) return { ok: false, error: t.common.noChefProfile };
  if (!sendsInvoices(chef.employmentType)) return { ok: false, error: t.invoices.nonZzpBody };
  if (!r2IsConfigured()) return { ok: false, error: t.upload.unavailable };
  const problem = args.mimeType === "application/pdf" ? uploadProblem(args, t) : t.upload.onlyPdf;
  if (problem) return { ok: false, error: problem };
  const r2Key = chefInvoiceKey(chef.id, crypto.randomUUID(), args.filename);
  const { url } = await getUploadUrl(r2Key, args.mimeType);
  return { ok: true, uploadUrl: url, documentId: r2Key };
}

export default async function ChefFacturenPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string }>;
}) {
  const sp = await searchParams;
  const { dict: t } = await getI18n();
  const session = await requireAuth("/chef/facturen");
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  if (!chef) notFound();

  const invoices = await listChefInvoices(chef.id);
  if (!sendsInvoices(chef.employmentType)) {
    return (
      <div className="pb-24">
        <p className={LABEL}>{t.invoices.eyebrow}</p>
        <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">{t.invoices.eyebrow}</h1>
        <p className="mt-6 rounded-lg border border-ink-200 bg-white p-8 text-center text-sm text-ink-500">
          {t.invoices.nonZzpBody}
        </p>
        <OwnInvoices invoices={invoices} t={t} />
      </div>
    );
  }

  const ready = await readyToInvoice(chef.id);
  const inputCls = `${fieldClass} mt-1`;

  return (
    <div className="pb-24">
      <p className={LABEL}>{t.invoices.eyebrow}</p>
      <h1 className="mt-2 font-serif text-3xl text-ink-900 md:text-4xl">{t.invoices.title}</h1>
      <p className="mt-3 max-w-prose text-sm text-ink-700">{t.invoices.intro}</p>

      {sp.ok === "submitted" ? (
        <p role="status" className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          {t.invoices.okSubmitted}
        </p>
      ) : null}

      {/* Ready to invoice */}
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
        <p className={LABEL}>{t.invoices.readyTitle}</p>
        {ready.amountCents > 0 ? (
          <p className="mt-1 text-sm text-ink-700">
            <strong>{formatEuro(ready.amountCents)}</strong>
            {fill(t.invoices.readyBody, {
              count: ready.count,
              unit: ready.count === 1 ? t.common.shift : t.common.shifts,
            })}
          </p>
        ) : (
          <p className="mt-1 text-sm text-ink-500">{t.invoices.readyEmpty}</p>
        )}
      </section>

      {/* Submit an invoice */}
      <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
        <p className={LABEL}>{t.invoices.submitTitle}</p>
        <AnswerForm action={submitInvoice} className="mt-3 space-y-3">
          <label className="block">
            <span className="text-sm text-ink-800">{t.invoices.amountField}</span>
            <MoneyInput name="amountEuro" required placeholder={t.invoices.amountPlaceholder} className="mt-1" />
          </label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="text-sm text-ink-800">{t.invoices.periodFrom}</span>
              <input name="periodFrom" type="date" className={inputCls} />
            </label>
            <label className="block">
              <span className="text-sm text-ink-800">{t.invoices.periodTo}</span>
              <input name="periodTo" type="date" className={inputCls} />
            </label>
          </div>
          <label className="block">
            <span className="text-sm text-ink-800">{t.invoices.referenceField}</span>
            <input name="reference" type="text" maxLength={120} className={inputCls} />
          </label>
          <label className="block">
            <span className="text-sm text-ink-800">{t.common.noteOptional}</span>
            <textarea name="note" rows={2} maxLength={500} className={inputCls} />
          </label>
          <InvoiceUploadField requestUpload={requestInvoiceUpload} />
          <SubmitButton busyText={t.common.busy} className={`${btnClass} max-w-full`}>
            {t.invoices.submitInvoice}
          </SubmitButton>
        </AnswerForm>
      </section>

      <OwnInvoices invoices={invoices} t={t} />
    </div>
  );
}

/** What this chef sent in. Also for a chef who works through payroll by now: the bell about a decision leads here. */
function OwnInvoices({ invoices, t }: { invoices: Awaited<ReturnType<typeof listChefInvoices>>; t: Dict }) {
  if (invoices.length === 0) return null;
  return (
    <section className="mt-6 rounded-lg border border-ink-200 bg-white p-5">
      <p className={LABEL}>{t.invoices.yourInvoices}</p>
      <ul className="mt-3 divide-y divide-ink-100">
        {invoices.map((inv) => {
          const chip = statusChip(inv.status, t);
          return (
            <li key={inv.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span className="min-w-0 text-ink-700">
                {formatEuro(inv.amountCents)}
                {inv.reference ? <span className="text-ink-400"> · {inv.reference}</span> : null}
                {inv.decisionNote && inv.status === "rejected" ? (
                  <span className="block text-xs text-burgundy">{inv.decisionNote}</span>
                ) : null}
              </span>
              <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs ${chip.cls}`}>{chip.label}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
