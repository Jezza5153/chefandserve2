/** The papers and receipts of a chef: adding, taking away, and why the office said no. */
import "./_storage";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { eq } from "drizzle-orm";

import DeclaratiesPage from "@/app/(chef)/chef/declaraties/page";
import { ChefDocUploader } from "@/app/(chef)/chef/documenten/ChefDocUploader";
import DocumentenPage from "@/app/(chef)/chef/documenten/page";
import { db } from "@/lib/db/client";
import { auditLog, chefDocuments, chefExpenseClaims, chefVacationRequests } from "@/lib/db/schema";
import { env } from "@/lib/env";

import { useDatabase } from "../_support/db";
import { makeChef, makeUser, redirectOf } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { actionOf, chefLogin, show, words } from "./_chef-portal";
import { form } from "./_hours";

useDatabase();
beforeEach(() => void (env.I18N_ENABLED = undefined));

const papers = (query: Record<string, string> = {}) => DocumentenPage({ searchParams: Promise.resolve(query) });
const claims = () => DeclaratiesPage({ searchParams: Promise.resolve({}) });
const inEnglish = () => {
  env.I18N_ENABLED = "true";
  cookieJar.set("cs_locale", "en");
};

async function paper(chefId: string, uploadedBy: string, more: Partial<typeof chefDocuments.$inferInsert> = {}) {
  const [row] = await db
    .insert(chefDocuments)
    .values({ chefId, uploadedBy, type: "certificate", filename: "diploma.pdf", r2Key: crypto.randomUUID(), ...more })
    .returning();
  return row!;
}
const isGone = async (id: string) =>
  (await db.select().from(chefDocuments).where(eq(chefDocuments.id, id)))[0]!.deletedAt !== null;

/** What the button "Ja, verwijder" of a page does, for any document somebody sends in. */
async function deleteButton(userId: string, chefId: string) {
  await paper(chefId, userId);
  const press = actionOf(await papers(), { button: "Ja, verwijder" });
  return (documentId: string) => redirectOf(press(form({ documentId })));
}
/** The page an action sends the chef to. */
const pageAt = async (address: string) =>
  words(await show(await papers(Object.fromEntries(new URL(address, "https://app.test.invalid").searchParams))));

test("deleting a document asks first", async () => {
  const { user, chef } = await chefLogin();
  await paper(chef.id, user.id);
  const html = await show(await papers());
  assert.equal(html.match(/<details/g)!.length, 1);
  const folded = html.match(/<details>(.*?)<\/details>/)![1]!;
  assert.match(folded, /^<summary[^>]*min-h-11[^>]*>Verwijderen<\/summary><form/);
  assert.match(words(folded), /Dan zien jij en kantoor dit document niet meer\. Ja, verwijder/);
  // Not one form that deletes stands outside of it.
  assert.doesNotMatch(html.replace(folded, ""), /name="documentId"/);
});

test("two taps delete a document once", async () => {
  const { user, chef } = await chefLogin();
  const remove = await deleteButton(user.id, chef.id);
  const { id } = await paper(chef.id, user.id);
  const answers = await Promise.all([remove(id), remove(id)]);
  assert.deepEqual(answers.sort(), ["/chef/documenten?error=gone", "/chef/documenten?ok=deleted"]);
  assert.equal(await isGone(id), true);
  assert.equal(await db.$count(auditLog, eq(auditLog.resourceId, id)), 1);
  assert.match(await pageAt("/chef/documenten?ok=deleted"), /Document verwijderd/);
  assert.match(await pageAt("/chef/documenten?error=gone"), /stond er al niet meer/);
});

test("a document that was checked, or that the office added, has no button and stays when somebody sends in the form", async () => {
  const { user, chef } = await chefLogin();
  const office = await makeUser();
  const remove = await deleteButton(user.id, chef.id);
  await db.delete(chefDocuments);
  const checked = await paper(chef.id, user.id, { type: "id_copy_front", status: "verified", verifiedAt: new Date(), verifiedBy: office.id });
  const payslip = await paper(chef.id, office.id, { type: "other", filename: "loonstrook.pdf" });

  const page = await show(await papers());
  assert.doesNotMatch(page, /name="documentId"/);
  assert.match(words(page), /kun je niet zelf verwijderen\. Klopt er iets niet\? Bel /);

  for (const [row, reason, sentence, english] of [
    [checked, "checked", /niet verwijderd: kantoor heeft het al gecontroleerd\. .*Bel \+?\d/, /not deleted: the office has already checked it\. .*Call \+?\d/],
    [payslip, "office", /niet verwijderd: kantoor heeft het hier neergezet\. .*Bel \+?\d/, /not deleted: the office put it here\. .*Call \+?\d/],
  ] as const) {
    env.I18N_ENABLED = undefined;
    const address = await remove(row.id);
    assert.equal(address, `/chef/documenten?error=${reason}`);
    assert.equal(await isGone(row.id), false);
    assert.match(await pageAt(address), sentence);
    inEnglish();
    assert.match(await pageAt(address), english);
  }
});

test("the document of another chef stays", async () => {
  const { user, chef } = await chefLogin();
  const remove = await deleteButton(user.id, chef.id);
  const other = await makeChef();
  const theirs = await paper(other.id, user.id);
  assert.equal(await remove(theirs.id), "/chef/documenten?error=gone");
  assert.equal(await isGone(theirs.id), false);
});

/** The props of the field on the documents page. */
function uploader(node: unknown): Parameters<typeof ChefDocUploader>[0] {
  const search = (one: unknown): Parameters<typeof ChefDocUploader>[0] | undefined => {
    if (Array.isArray(one)) return one.map(search).find(Boolean);
    const element = one as { type?: unknown; props?: { children?: unknown } } | null;
    if (!element?.props) return undefined;
    return element.type === ChefDocUploader ? (element.props as never) : search(element.props.children);
  };
  return search(node)!;
}

test("a chef says which side of the ID card it is, and that is stored", async () => {
  await chefLogin();
  const page = await papers();
  assert.match(words(await show(page)), /ID \(voorkant\) ID \(achterkant\) Paspoort \(de pagina met je foto\) Certificaat/);
  const { requestUpload } = uploader(page);
  const file = { filename: "id.jpg", mimeType: "image/jpeg", sizeBytes: 1000 };
  for (const type of ["id_copy_front", "id_copy_back", "id_document", "bank_card"]) {
    assert.equal((await requestUpload(type, file)).ok, true);
  }
  const stored = await db.select().from(chefDocuments).orderBy(chefDocuments.createdAt);
  // A kind that is not on the list is not taken from the form.
  assert.deepEqual(stored.map((d) => d.type), ["id_copy_front", "id_copy_back", "id_document", "other"]);
});

test("why a file is refused is in the language of the chef", async () => {
  await chefLogin();
  const { requestUpload } = uploader(await papers());
  const receipt = actionOf(await claims(), { prop: "requestUpload" }) as unknown as (file: object) => ReturnType<typeof requestUpload>;
  const word = { filename: "cv.docx", mimeType: "application/msword", sizeBytes: 1000 };
  const big = { filename: "scan.pdf", mimeType: "application/pdf", sizeBytes: 10 * 1024 * 1024 + 1 };
  const answers = async () => [
    await requestUpload("other", word), await receipt(word), await requestUpload("other", big), await receipt(big),
  ].map((answer) => (answer.ok ? "ok" : answer.error));

  const [type, , size] = await answers();
  assert.match(type!, /Dit soort bestand kan niet/);
  assert.match(size!, /te groot \(11 MB\)\. Het mag hoogstens 10 MB/);
  assert.deepEqual(await answers(), [type, type, size, size]);
  inEnglish();
  const [typeEn, , sizeEn] = await answers();
  assert.match(typeEn!, /This type of file is not possible/);
  assert.match(sizeEn!, /too big \(11 MB\)\. It can be at most 10 MB/);
  assert.equal(await db.$count(chefDocuments), 0);
});

test("the reason of a refusal is with the request, and not with one of another chef", async () => {
  const { user, chef } = await chefLogin();
  const other = await makeChef();
  const refused = { status: "rejected" as const, decidedAt: new Date() };
  await db.insert(chefExpenseClaims).values([
    { chefId: chef.id, requestedBy: user.id, category: "parkeren", amountCents: 1250, ...refused, decisionNote: "De bon is niet leesbaar" },
    { chefId: other.id, requestedBy: user.id, category: "parkeren", amountCents: 900, ...refused, decisionNote: "Van een ander" },
    { chefId: chef.id, requestedBy: user.id, category: "ov", amountCents: 700, status: "approved", decisionNote: "Alleen voor kantoor" },
  ]);
  await db.insert(chefVacationRequests).values([
    { chefId: chef.id, requestedBy: user.id, kind: "payout", amountCents: 15000, ...refused, decisionNote: "Vraag het in mei opnieuw" },
    { chefId: chef.id, requestedBy: user.id, kind: "time_off", startDate: "2027-07-09", endDate: "2027-07-10", ...refused, decisionNote: "Die week is vol" },
  ]);
  const text = words(await show(await claims()));
  assert.match(text, /Parkeren · € 12,50 Afgewezen Reden: De bon is niet leesbaar/);
  assert.match(text, /Vakantiegeld · € 150,00 Afgewezen Reden: Vraag het in mei opnieuw/);
  assert.match(text, /Vrije dagen · vr 9 jul – za 10 jul Afgewezen Reden: Die week is vol/);
  assert.doesNotMatch(text, /Van een ander|Alleen voor kantoor/);
  inEnglish();
  assert.match(words(await show(await claims())), /Days off · Fri,? 9 Jul – Sat,? 10 Jul .*Reason: Die week is vol/);
});

test("an example of an amount is written the way the chef reads it", async () => {
  await chefLogin();
  assert.match(await show(await claims()), /placeholder="bijv\. 150,00"[\s\S]*placeholder="bijv\. 12,50"/);
  inEnglish();
  assert.match(await show(await claims()), /placeholder="e\.g\. 150\.00"[\s\S]*placeholder="e\.g\. 12\.50"/);
});
