/** Papers a chef sent in open from the office pages, and each opening is in the log. */
import "./_storage";

import assert from "node:assert/strict";
import { test } from "node:test";

import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";

import InvoicePage from "@/app/(admin)/admin/business/chef-invoices/[id]/page";
import InvoicesPage from "@/app/(admin)/admin/business/chef-invoices/page";
import RequestsPage from "@/app/(admin)/admin/business/chef-requests/page";
import { GET as officeFile } from "@/app/api/office-file/[kind]/[id]/route";
import { db } from "@/lib/db/client";
import { auditLog, chefExpenseClaims, chefInvoices } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, signIn } from "../_support/factories";

useDatabase();

/** Follow the link on the page the way a browser does. */
async function openLinkOn(page: Promise<React.ReactElement>, kind: string) {
  const html = renderToStaticMarkup(await page);
  assert.doesNotMatch(html, /storage\.test\.invalid/, "the page itself gives no way around the log");
  const [, id] = new RegExp(`href="/api/office-file/${kind}/([^"/]+)"`).exec(html) ?? [];
  assert.ok(id, html);
  const answer = await officeFile(new Request("https://app.test.invalid/"), { params: Promise.resolve({ kind, id }) });
  return { id, location: answer.headers.get("location") ?? "" };
}
const logged = async (action: string) =>
  (await db.select().from(auditLog).where(eq(auditLog.action, action))).map((l) => [l.userId, l.resourceId]);

test("opening the invoice of a chef leaves a line with who and which", async () => {
  const chef = await makeChef();
  await db
    .insert(chefInvoices)
    .values({ chefId: chef.id, amountCents: 100, status: "submitted", submittedAt: new Date(), invoiceR2Key: `chefs/${chef.id}/invoices/f1.pdf` });
  const user = await signIn({ role: "owner" });
  const { id, location } = await openLinkOn(InvoicesPage({ searchParams: Promise.resolve({}) }), "chef-invoice");
  assert.match(location, /invoices\/f1\.pdf/);
  // The page where it is checked has the same link.
  const checked = await openLinkOn(InvoicePage({ params: Promise.resolve({ id }) }), "chef-invoice");
  assert.equal(checked.id, id);
  assert.deepEqual(await logged("chef_invoices.downloaded"), [[user.id, id], [user.id, id]]);
});

test("opening a receipt leaves a line with who and which", async () => {
  const chef = await makeChef();
  await db
    .insert(chefExpenseClaims)
    .values({ chefId: chef.id, category: "parkeren", amountCents: 850, receiptR2Key: `chefs/${chef.id}/bon.jpg` });
  const user = await signIn({ role: "owner" });
  const { id, location } = await openLinkOn(RequestsPage({ searchParams: Promise.resolve({}) }), "receipt");
  assert.match(location, /bon\.jpg/);
  assert.deepEqual(await logged("chef_expense_claims.downloaded"), [[user.id, id]]);
});
