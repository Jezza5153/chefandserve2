/**
 * /chef/declaraties — CHEF-PR9b. The chef files vacation-money payouts + expense
 * (reiskosten) claims, and sees the status of their own requests. A REQUEST, not
 * an instant mutation — the owner decides. Auth IS the lookup (session → chefs.userId).
 */
import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";

import { AnswerForm } from "@/components/forms/AnswerForm";
import { btnClass, fieldClass, MoneyInput } from "@/components/forms/Fields";
import { SubmitButton } from "@/components/forms/SubmitButton";
import { db } from "@/lib/db/client";
import { chefs } from "@/lib/db/schema";
import {
  createExpenseClaim,
  createVacationRequest,
  listChefExpenseClaims,
  listChefVacationRequests,
} from "@/lib/domain/chef-requests";
import { getChefVacationEstimate } from "@/lib/domain/chef-payments";
import { formatDutchDay } from "@/lib/dutch-time";
import { parseEuroCents } from "@/lib/euro";
import { goTo } from "@/lib/go-to";
import { formatEuro } from "@/lib/hours-labels";
import { getI18n } from "@/lib/i18n/server";
import { fill, INTL_TAG } from "@/lib/i18n/locales";
import { type Dict } from "@/lib/i18n/get-dict";
import { requireAuth } from "@/lib/permissions";
import { chefExpenseReceiptKey, getUploadUrl, r2IsConfigured } from "@/lib/r2";
import { uploadProblem } from "@/lib/upload-problem";

import { ReceiptUploadField } from "./ReceiptUploadField";

export const metadata = { title: "Declaraties", robots: { index: false } };
export const dynamic = "force-dynamic";

const LABEL = "font-ui text-[11px] uppercase tracking-[0.18em] text-burgundy";

function statusChip(status: string, t: Dict): { label: string; cls: string } {
  switch (status) {
    case "approved":
      return { label: t.status.approved, cls: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    case "rejected":
      return { label: t.status.rejected, cls: "bg-burgundy/10 text-burgundy border-burgundy/20" };
    case "cancelled":
      return { label: t.status.cancelled, cls: "bg-ink-100 text-ink-500 border-ink-200" };
    default:
      return { label: t.status.pending, cls: "bg-amber-50 text-amber-700 border-amber-200" };
  }
}

const categoryLabel = (t: Dict, c: string): string =>
  t.expenses.categories[c as keyof Dict["expenses"]["categories"]] ?? c;

/** Why the domain refused a request, in the chef's language. */
function refused(reason: string | undefined, t: Dict): string {
  if (reason === "bad-amount") return t.common.amountZero;
  if (reason === "amount-too-large") return t.common.amountTooHigh;
  return t.common.amountError;
}

async function submitVacation(_previous: string | null, formData: FormData): Promise<string | null> {
  "use server";
  const session = await requireAuth();
  const { dict: t } = await getI18n();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  if (!chef) return t.common.noChefProfile;
  if (chef.employmentType === "zzp") return t.expenses.noVacationZzp;
  const amount = parseEuroCents(formData.get("amountEuro"));
  if (amount.error) return t.common.amountProblem[amount.error];
  const res = await createVacationRequest({
    chefId: chef.id,
    requestedBy: session.user.id,
    kind: "payout",
    amountCents: amount.cents ?? 0,
    note: String(formData.get("note") ?? ""),
  });
  if (!res.ok) return refused(res.reason, t);
  goTo("/chef/declaraties?ok=vacation");
}

async function submitExpense(_previous: string | null, formData: FormData): Promise<string | null> {
  "use server";
  const session = await requireAuth();
  const { dict: t } = await getI18n();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  if (!chef) return t.common.noChefProfile;
  const amount = parseEuroCents(formData.get("amountEuro"));
  if (amount.error) return t.common.amountProblem[amount.error];
  const cat = String(formData.get("category") ?? "overig");
  const allowed = ["reiskosten", "parkeren", "ov", "kilometers", "overig"];
  // Receipt is uploaded client-side first; only accept a key under THIS chef's
  // own R2 prefix (defence-in-depth — never trust an arbitrary client key).
  const rawKey = String(formData.get("receiptR2Key") ?? "").trim();
  const receiptR2Key = rawKey.startsWith(`chefs/${chef.id}/expenses/`) ? rawKey : null;
  const res = await createExpenseClaim({
    chefId: chef.id,
    requestedBy: session.user.id,
    category: (allowed.includes(cat) ? cat : "overig") as ExpenseCategory,
    amountCents: amount.cents ?? 0,
    description: String(formData.get("description") ?? ""),
    receiptR2Key,
  });
  if (!res.ok) return refused(res.reason, t);
  goTo("/chef/declaraties?ok=expense");
}

/** CHEF-PR9b: presigned PUT for an expense receipt (browser uploads direct to R2). */
async function requestReceiptUpload(args: {
  filename: string;
  mimeType: string;
  sizeBytes: number;
}): Promise<{ ok: true; uploadUrl: string; documentId: string } | { ok: false; error: string }> {
  "use server";
  const session = await requireAuth();
  const { dict: t } = await getI18n();
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  if (!chef) return { ok: false, error: t.common.noChefProfile };
  if (!r2IsConfigured()) return { ok: false, error: t.upload.unavailable };
  const problem = uploadProblem(args, t);
  if (problem) return { ok: false, error: problem };
  const receiptId = crypto.randomUUID();
  const r2Key = chefExpenseReceiptKey(chef.id, receiptId, args.filename);
  const { url } = await getUploadUrl(r2Key, args.mimeType);
  // documentId carries the r2Key back so the form can submit it with the claim.
  return { ok: true, uploadUrl: url, documentId: r2Key };
}

type ExpenseCategory = "reiskosten" | "parkeren" | "ov" | "kilometers" | "overig";

export default async function ChefDeclaratiesPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string }>;
}) {
  const sp = await searchParams;
  const { locale, dict: t } = await getI18n();
  const session = await requireAuth("/chef/declaraties");
  const chef = await db.query.chefs.findFirst({ where: eq(chefs.userId, session.user.id) });
  if (!chef) notFound();
  const zzp = chef.employmentType === "zzp";
  const [estimate, vacReqs, expClaims] = await Promise.all([
    zzp ? null : getChefVacationEstimate(chef.id),
    listChefVacationRequests(chef.id),
    listChefExpenseClaims(chef.id),
  ]);

  const inputCls = `${fieldClass} mt-1`;
  const btnCls = `${btnClass} max-w-full`;
  const day = (key: string) => formatDutchDay(key, undefined, INTL_TAG[locale]);
  const requests = [
    ...vacReqs.map((r) => ({
      ...r,
      what: r.kind === "time_off" ? t.expenses.timeOffItem : t.expenses.vacationItem,
      detail:
        r.kind === "time_off"
          ? [...new Set([r.startDate, r.endDate])].flatMap((d) => (d ? [day(d)] : [])).join(" – ")
          : formatEuro(r.amountCents ?? 0),
    })),
    ...expClaims.map((c) => ({ ...c, what: categoryLabel(t, c.category), detail: formatEuro(c.amountCents) })),
  ];

  return (
    <div className="pb-24">
      <p className={LABEL}>{t.expenses.eyebrow}</p>
      <h1 className="mt-2 hyphens-auto font-serif text-2xl text-ink-900 sm:text-3xl md:text-4xl">{zzp ? t.expenses.titleZzp : t.expenses.title}</h1>
      <p className="mt-3 max-w-prose text-sm text-ink-700">{zzp ? t.expenses.introZzp : t.expenses.intro}</p>

      {sp.ok === "vacation" ? (
        <p role="status" className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          {t.expenses.okVacation}
        </p>
      ) : sp.ok === "expense" ? (
        <p role="status" className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          {t.expenses.okExpense}
        </p>
      ) : null}

      <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Vacation payout. A freelancer gets no holiday pay from us. */}
        {estimate ? (
          <section className="min-w-0 rounded-lg border border-ink-200 bg-white p-4 sm:p-5">
            <p className={LABEL}>{t.expenses.vacationPayout}</p>
            <p className="mt-2 text-sm text-ink-700">
              {t.expenses.vacationEstimateA}
              <strong>{formatEuro(estimate.accruedCents)}</strong>
              {fill(t.expenses.vacationEstimateB, { pct: estimate.pct })}
            </p>
            <AnswerForm action={submitVacation} className="mt-4 space-y-3">
              <label className="block">
                <span className="text-sm text-ink-800">{t.expenses.amountField}</span>
                <MoneyInput name="amountEuro" required placeholder={t.expenses.vacationExample} className="mt-1" />
              </label>
              <label className="block">
                <span className="text-sm text-ink-800">{t.common.noteOptional}</span>
                <textarea name="note" rows={2} maxLength={1000} className={inputCls} />
              </label>
              <SubmitButton busyText={t.common.busy} className={btnCls}>
                {t.expenses.submitRequest}
              </SubmitButton>
            </AnswerForm>
          </section>
        ) : null}

        {/* Expense claim */}
        <section className="min-w-0 rounded-lg border border-ink-200 bg-white p-4 sm:p-5">
          <p className={LABEL}>{t.expenses.declareCosts}</p>
          <p className="mt-2 text-sm text-ink-700">{t.expenses.declareIntro}</p>
          <AnswerForm action={submitExpense} className="mt-4 space-y-3">
            <label className="block">
              <span className="text-sm text-ink-800">{t.expenses.kindField}</span>
              <select name="category" className={inputCls} defaultValue="reiskosten">
                {Object.keys(t.expenses.categories).map((v) => (
                  <option key={v} value={v}>
                    {categoryLabel(t, v)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-sm text-ink-800">{t.expenses.amountField}</span>
              <MoneyInput name="amountEuro" required placeholder={t.expenses.claimExample} className="mt-1" />
            </label>
            <label className="block">
              <span className="text-sm text-ink-800">{t.expenses.descriptionOptional}</span>
              <textarea name="description" rows={2} maxLength={1000} className={inputCls} />
            </label>
            <ReceiptUploadField requestUpload={requestReceiptUpload} />
            <SubmitButton busyText={t.common.busy} className={btnCls}>
              {t.expenses.submitClaim}
            </SubmitButton>
          </AnswerForm>
        </section>
      </div>

      {/* Own requests */}
      {requests.length > 0 ? (
        <section className="mt-6 rounded-lg border border-ink-200 bg-white p-4 sm:p-5">
          <p className={LABEL}>{t.expenses.yourRequests}</p>
          <ul className="mt-3 divide-y divide-ink-100">
            {requests.map((r) => {
              const chip = statusChip(r.status, t);
              return (
                <li key={r.id} className="py-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span className="min-w-0 text-ink-700">
                      {r.what} <span className="text-ink-500">· {r.detail}</span>
                    </span>
                    <span className={`rounded-full border px-2.5 py-0.5 text-xs ${chip.cls}`}>{chip.label}</span>
                  </div>
                  {r.status === "rejected" && r.decisionNote ? (
                    <p className="mt-1 whitespace-pre-wrap break-words text-ink-900">
                      {fill(t.expenses.reason, { note: r.decisionNote })}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
