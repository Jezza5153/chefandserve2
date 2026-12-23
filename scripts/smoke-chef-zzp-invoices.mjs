/**
 * Smoke — chef ZZP self-billing (CHEF-PR7). Read-only.
 * 1. chef_invoices table + enum present (mig 0071).
 * 2. decide transition guards (mirror decideChefInvoice): approve/reject only from
 *    'submitted'; paid only from 'approved'. amount validation. PDF key prefix guard.
 * 3. approving (mirror chef-invoice-sums): the VAT is at most 21%, and more than the approved
 *    work needs a reason. Nothing stands on two invoices, or on an invoice and in payroll.
 * Run (dev only): node --env-file=.env.local scripts/smoke-chef-zzp-invoices.mjs
 */
import "./lib/test-db.mjs";
import { neon } from "@neondatabase/serverless";
const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL ?? "";
if (!/ep-green-mouse/.test(url)) throw new Error("dev only");
const sql = neon(url);
let f = 0; const ok = (l, p) => { console.log(`${p?"✓":"✗"} ${l}`); if(!p) f++; };

const t = await sql`SELECT to_regclass(${"public.chef_invoices"}) t`;
ok("chef_invoices table present", t[0].t !== null);
const e = await sql`SELECT e.enumlabel v FROM pg_type ty JOIN pg_enum e ON e.enumtypid=ty.oid WHERE ty.typname='chef_invoice_status' ORDER BY e.enumsortorder`;
ok("status enum = concept/submitted/approved/paid/rejected",
  e.map(r=>r.v).join(",") === "concept,submitted,approved,paid,rejected");

const i = await sql`SELECT to_regclass(${"public.chef_invoice_items"}) t`;
ok("chef_invoice_items table present", i[0].t !== null);
const [{ n: twice }] = await sql`
  SELECT count(*)::int n FROM chef_invoice_items i JOIN payroll_batch_lines l ON l.status <> 'void'
    AND (l.shift_hours_id = i.shift_hours_id OR l.expense_claim_id = i.expense_claim_id OR l.correction_id = i.correction_id)`;
ok("no work on an invoice and in payroll", twice === 0);
const [{ n: silent }] = await sql`
  SELECT count(*)::int n FROM chef_invoices
  WHERE status IN ('approved','paid') AND expected_cents IS NOT NULL
    AND amount_cents - vat_cents > expected_cents AND approval_reason IS NULL`;
ok("more than expected always has a reason", silent === 0);

// decide guard: which current statuses allow which decision
const allows = (decision, current) => (decision === "paid" ? ["approved"] : ["submitted"]).includes(current);
ok("approve from submitted", allows("approved","submitted"));
ok("reject from submitted", allows("rejected","submitted"));
ok("cannot approve from concept", !allows("approved","concept"));
ok("cannot approve an already-approved", !allows("approved","approved"));
ok("paid only from approved", allows("paid","approved") && !allows("paid","submitted"));

const validAmount = (c) => Number.isFinite(c) && c > 0 && c <= 5_000_000;
ok("€540 valid", validAmount(54000));
ok("€0 invalid", !validAmount(0));
ok("€50001 too large", !validAmount(5_000_100));

// Mirror vatProblem and checkInvoice.
const maxVat = (amount) => Math.floor((amount * 2100) / 12100) + 10;
ok("€50,40 VAT on €290,40 can be right", 5040 <= maxVat(29040));
ok("€60 VAT on €290,40 cannot", !(6000 <= maxVat(29040)));
const needsReason = (amount, vat, expected) => amount - vat - expected > 0;
ok("€3,63 more needs a reason", needsReason(29040, 5040, 23637));
ok("exactly the approved work needs none", !needsReason(29040, 5040, 24000));

// Who sends invoices (mirror sendsInvoices)
const sends = (type) => type === "zzp" || type === "both";
ok("zzp and both send invoices, payroll and unknown do not", sends("zzp") && sends("both") && !sends("payroll") && !sends(null));

// PDF key prefix guard (mirror createChefInvoice): only this chef's invoices/ prefix
const acceptKey = (chefId, key) => !!key && key.startsWith(`chefs/${chefId}/invoices/`);
ok("own invoices/ key accepted", acceptKey("c1","chefs/c1/invoices/u/x.pdf"));
ok("other chef key rejected", !acceptKey("c1","chefs/c2/invoices/u/x.pdf"));

console.log(f === 0 ? "\nSMOKE PASS" : `\nSMOKE FAIL (${f})`);
process.exit(f === 0 ? 0 : 1);
