/** Every file that leaves the system leaves one line behind: who, what and how many rows. */
import "./_storage";

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { desc, eq, sql } from "drizzle-orm";

import { batchAanmaken } from "@/app/(admin)/admin/business/betalingen/actions";
import { POST as bankFile } from "@/app/(admin)/admin/business/betalingen/[id]/sepa.xml/route";
import { GET as invoicesCsv } from "@/app/(admin)/admin/business/invoices/export.csv/route";
import { GET as payrollCsv } from "@/app/(admin)/admin/business/payroll/[id]/export.csv/route";
import { GET as chefDocument } from "@/app/api/chef-document/[id]/route";
import { GET as chefPhoto } from "@/app/api/chef-photo/[id]/route";
import { GET as officeFile } from "@/app/api/office-file/[kind]/[id]/route";
import { nextBankDay } from "@/lib/bank-days";
import { encryptPii } from "@/lib/crypto";
import { db } from "@/lib/db/client";
import {
  auditLog,
  betaalbatches,
  chefDocuments,
  chefInvoices,
  clientDocuments,
  chefs,
  clients,
  invoiceLines,
  invoices,
} from "@/lib/db/schema";
import { listChefDocuments } from "@/lib/domain/chef-documents";
import { listClientDocuments } from "@/lib/domain/client-documents";
import { createPayrollBatch, parsePayrollPeriod } from "@/lib/domain/payroll";
import { addDaysToKey, amsterdamDayKey } from "@/lib/dutch-time";

import { useDatabase } from "../_support/db";
import { makeChef, makeHours, makeJob, redirectOf, signIn } from "../_support/factories";
import { fillCompany } from "./_company";
import { form } from "./_hours";

useDatabase();

const request = (path = "") => new Request(`https://app.test.invalid/${path}`);
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const lines = (action: string) =>
  db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(desc(auditLog.createdAt));

/** From now on the audit log takes no new lines. */
async function logIsDown(t: TestContext) {
  await db.execute(sql`alter table audit_log add constraint log_is_down check (false) not valid`);
  t.after(() => db.execute(sql`alter table audit_log drop constraint log_is_down`));
}

async function payrollBatch(userId: string) {
  const job = await makeJob({ shift: { startsAt: new Date("2026-10-12T08:00:00Z") }, placement: { status: "completed" } });
  await db.update(chefs).set({ fullName: "=Jansen", employmentType: "payroll" }).where(eq(chefs.id, job.chef.id));
  await makeHours({ placementId: job.placement.id, shiftId: job.shift.id, chefId: job.chef.id, clientId: job.client.id });
  const period = parsePayrollPeriod("2026-10-01", "2026-10-31")!;
  const made = await createPayrollBatch({ period, chosenHoursIds: [], actorUserId: userId });
  assert.ok(made.ok);
  return made.batchId;
}

const makeDocument = async (type: typeof chefDocuments.$inferInsert.type, values: Partial<typeof chefDocuments.$inferInsert> = {}) => {
  const chef = await makeChef();
  const [doc] = await db
    .insert(chefDocuments)
    .values({ chefId: chef.id, type, filename: "scan.pdf", r2Key: `chefs/${chef.id}/scan.pdf`, mimeType: "application/pdf", ...values })
    .returning();
  return { chef, doc: doc! };
};

test("the payroll file is logged without its content, and is not given without that line", async (t) => {
  const owner = await signIn({ role: "owner" });
  const id = await payrollBatch(owner.id);

  const text = await (await payrollCsv(request(), at(id))).text();
  assert.match(text, /;'=Jansen;/);
  const [line, ...more] = await lines("payroll_batches.downloaded");
  assert.equal(more.length, 0);
  assert.deepEqual([line!.userId, line!.resourceId, line!.after], [owner.id, id, { rows: 1 }]);

  await logIsDown(t);
  const refused = await payrollCsv(request(), at(id));
  assert.equal(refused.status, 503);
  assert.doesNotMatch(await refused.text(), /Jansen/);
});

test("the invoice file is logged with the number of rows, and amounts are numbers", async () => {
  const owner = await signIn({ role: "owner" });
  const { client } = await makeJob();
  await db.insert(invoices).values({
    clientId: client.id,
    number: "2026-0001",
    status: "credit",
    periodStart: new Date("2026-10-01"),
    periodEnd: new Date("2026-10-31"),
    issueDate: new Date("2026-11-01"),
    dueDate: new Date("2026-11-15"),
    billToName: "+31 Catering; Utrecht",
    subtotalCents: -10_000,
    vatRateBps: 2100,
    vatCents: -2100,
    totalCents: -12_100,
  });

  const text = await (await invoicesCsv(request("?status=credit"))).text();
  assert.match(text, /^2026-0001;"'\+31 Catering; Utrecht";.*;-100,00;21;-21,00;-121,00;credit;/m);
  const [line] = await lines("invoices.downloaded");
  assert.deepEqual([line!.userId, line!.after], [owner.id, { rows: 1, status: "credit" }]);
});

test("the invoice file has a row per VAT rate that add up to the invoice, and drafts only when asked", async () => {
  const owner = await signIn({ role: "owner" });
  const { client } = await makeJob();
  const invoice = {
    clientId: client.id, periodStart: new Date("2026-10-01"), periodEnd: new Date("2026-10-31"),
    issueDate: new Date("2026-11-01"), dueDate: new Date("2026-11-15"), billToName: "Hotel",
  };
  const make = async (values: Partial<typeof invoices.$inferInsert> & { number: string }) =>
    (await db.insert(invoices).values({ ...invoice, ...values }).returning())[0]!;
  // One cent more VAT than the lines give now: the client has it like this.
  const sent = await make({ number: "2026-0001", status: "sent", clientReference: "PO-1", subtotalCents: 11_055, vatCents: 2_196, totalCents: 13_251 });
  await db.insert(invoiceLines).values([
    { invoiceId: sent.id, kind: "fee", description: "Voorrijden", amountCents: 10_000 },
    { invoiceId: sent.id, kind: "expense", description: "Maaltijden", amountCents: 1_055, vatRateBps: 900 },
  ]);
  const credit = await make({ number: "2026-0002", status: "credit", creditsInvoiceId: sent.id, subtotalCents: -5_000, vatCents: 0, totalCents: -5_000 });
  await db.insert(invoiceLines).values({ invoiceId: credit.id, kind: "other", description: "Terug", amountCents: -5_000, vatRateBps: 0, vatNote: "reverse_charged" });
  await make({ number: "2026-0003", status: "draft", issuedAt: new Date(), totalCents: 0 });
  await make({ number: "concept-1234", status: "draft", subtotalCents: 77_700, periodEnd: new Date("2026-10-15") });
  await make({ number: "concept-5678", status: "void" });

  const rowsOf = async (query = "") => {
    const text = (await (await invoicesCsv(request(query))).text()).replace("\uFEFF", "").trim();
    const [header, ...rows] = text.split("\r\n").map((line) => line.split(";"));
    return rows.map((cells) => Object.fromEntries(header!.map((name, i) => [name, cells[i]!])));
  };
  const rows = await rowsOf();
  assert.deepEqual(rows.map((r) => [r.number, r.subtotal_eur, r.vat_rate_pct, r.vat_eur, r.total_eur, r.status]), [
    ["2026-0003", "0,00", "21", "0,00", "0,00", "issued"],
    ["2026-0002", "-50,00", "0", "0,00", "-50,00", "credit"],
    ["2026-0001", "100,00", "21", "21,01", "121,01", "sent"],
    ["2026-0001", "10,55", "9", "0,95", "11,50", "sent"],
  ]);
  assert.deepEqual(rows.slice(1, 3).map((r) => [r.factuursoort, r.crediteert_factuur, r.ordernummer, r.btw_reden]), [
    ["creditfactuur", "2026-0001", "", "verlegd"],
    ["factuur", "", "PO-1", ""],
  ]);
  // What is open is of the whole invoice, so it stands on one of its rows. A credit invoice has nothing open.
  assert.deepEqual(rows.map((r) => r.open_eur), ["0,00", "", "82,51", ""]);
  const [line] = await lines("invoices.downloaded");
  assert.deepEqual([line!.userId, line!.after], [owner.id, { rows: 4, status: "issued" }]);

  const drafts = await rowsOf("?status=draft");
  assert.deepEqual(drafts.map((r) => [r.number, r.issue_date, r.due_date, r.status, r.open_eur]).sort(), [
    ["", "", "", "draft", ""],
    ["2026-0003", "2026-11-01", "2026-11-15", "issued", "0,00"],
  ]);
});

test("the bank file is not given, and the batch stays as it was, when it cannot be logged", async (t) => {
  await signIn({ role: "owner" });
  await fillCompany();
  const chef = await makeChef({ employmentType: "zzp", ibanEncrypted: await encryptPii("NL91ABNA0417164300") });
  const [invoice] = await db
    .insert(chefInvoices)
    .values({ chefId: chef.id, amountCents: 50_000, status: "approved", reference: "F-1", submittedAt: new Date() })
    .returning();
  await redirectOf(batchAanmaken(form({ factuur: [invoice!.id], uitvoerDatum: nextBankDay(addDaysToKey(amsterdamDayKey(new Date()), 1)) })));
  const batch = async () => (await db.select().from(betaalbatches))[0]!;

  await db.execute(sql`alter table audit_log add constraint log_is_down check (false) not valid`);
  t.after(() => db.execute(sql`alter table audit_log drop constraint if exists log_is_down`));
  const refused = await bankFile(request(), at((await batch()).id));
  assert.equal(refused.status, 303);
  assert.doesNotMatch(await refused.text(), /NL91/);
  assert.equal((await batch()).status, "concept");

  await db.execute(sql`alter table audit_log drop constraint log_is_down`);
  const given = await bankFile(request(), at((await batch()).id));
  assert.match(await given.text(), /NL91ABNA0417164300/);
  assert.equal((await lines("betaalbatches.file_generated")).length, 1);
});

test("opening an identity paper is logged, and does not happen without that line", async (t) => {
  const owner = await signIn({ role: "owner" });
  const { chef, doc } = await makeDocument("id_copy_front");

  const [listed] = await listChefDocuments(chef.id);
  assert.equal(listed!.downloadUrl, `/api/chef-document/${doc.id}`, "the pages link to the route that logs");
  const opened = await chefDocument(request(), at(doc.id));
  assert.match(opened.headers.get("location")!, /^https:\/\/.*storage\.test\.invalid\//);
  const [line] = await lines("chef_documents.downloaded");
  assert.deepEqual([line!.userId, line!.resourceId, line!.after], [owner.id, doc.id, { type: "id_copy_front", chefId: chef.id }]);

  await logIsDown(t);
  const refused = await chefDocument(request(), at(doc.id));
  assert.equal(refused.status, 503);
  assert.equal(refused.headers.get("location"), null);
  const { doc: cv } = await makeDocument("cv");
  assert.equal((await chefDocument(request(), at(cv.id))).status, 302);
});

test("a planner opens the papers on the page of a chef, a client does not", async () => {
  const { doc } = await makeDocument("id_document");
  await signIn({ role: "planner" });
  assert.equal((await chefDocument(request(), at(doc.id))).status, 302);

  const user = await signIn({ user: { kind: "client" } });
  await db.insert(clients).values({ companyName: "Hotel", userId: user.id });
  assert.equal((await chefDocument(request(), at(doc.id))).status, 403);
  assert.equal((await lines("chef_documents.downloaded")).length, 1);
});

test("a photo on a page counts once a day for each person who looks", async () => {
  const owner = await signIn({ role: "owner" });
  const { doc } = await makeDocument("photo", { mimeType: "image/jpeg" });
  for (let i = 0; i < 3; i++) assert.equal((await chefPhoto(request(), at(doc.id))).status, 302);
  assert.deepEqual((await lines("chef_documents.downloaded")).map((l) => l.userId), [owner.id]);

  await db.update(auditLog).set({ createdAt: new Date(Date.now() - 25 * 3600_000) });
  await chefPhoto(request(), at(doc.id));
  assert.equal((await lines("chef_documents.downloaded")).length, 2);
});

test("the office opens papers of a client and invoices of a chef, each with a line in the log", async () => {
  const client = (await db.insert(clients).values({ companyName: "Hotel" }).returning())[0]!;
  const [paper] = await db
    .insert(clientDocuments)
    .values({ clientId: client.id, type: "rie_document", filename: "rie.pdf", r2Key: "clients/rie.pdf" })
    .returning();
  const chef = await makeChef();
  const [invoice] = await db
    .insert(chefInvoices)
    .values({ chefId: chef.id, amountCents: 100, invoiceR2Key: "chefs/f1.pdf" })
    .returning();
  const open = (kind: string, id: string) => officeFile(request(), { params: Promise.resolve({ kind, id }) });
  assert.equal((await listClientDocuments(client.id).then((l) => l[0]!)).downloadUrl, `/api/office-file/client-document/${paper!.id}`);

  await signIn({ user: { kind: "client" } });
  assert.equal((await open("client-document", paper!.id)).status, 403);

  await signIn({ role: "owner" });
  assert.match((await open("client-document", paper!.id)).headers.get("location")!, /clients\/rie\.pdf/);
  assert.match((await open("chef-invoice", invoice!.id)).headers.get("location")!, /chefs\/f1\.pdf/);
  assert.equal((await lines("client_documents.downloaded"))[0]!.resourceId, paper!.id);
  assert.equal((await lines("chef_invoices.downloaded"))[0]!.resourceId, invoice!.id);
  assert.equal((await open("toString", paper!.id)).status, 404);
  assert.equal((await open("receipt", "nee")).status, 404);
});
