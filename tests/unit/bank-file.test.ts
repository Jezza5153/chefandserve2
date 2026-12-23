/** The file for the bank, held against the rules of pain.001.001.03 as they are written out here. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { bouwSepaBestand, type SepaBetaling, type SepaOpdracht } from "@/lib/sepa";

type Element = { name: string; text: string; children: Element[] };

/** The file as a tree. Enough for a file without comments, and strict about what closes what. */
function parse(xml: string): Element {
  const root: Element = { name: "", text: "", children: [] };
  const open = [root];
  for (const [, tag, text] of xml.replace(/^<\?xml[^>]*\?>\s*/, "").matchAll(/<([^>]+)>([^<]*)/g)) {
    const at = open.at(-1)!;
    if (tag!.startsWith("/")) {
      assert.equal(tag!.slice(1), at.name, "every element is closed where it was opened");
      open.pop();
      continue;
    }
    const element = { name: tag!.split(" ")[0]!, text: text!.trim(), children: [] };
    at.children.push(element);
    open.push(element);
  }
  assert.equal(open.length, 1, "every element is closed");
  return root.children[0]!;
}
const all = (e: Element, name: string): Element[] => [
  ...e.children.filter((c) => c.name === name),
  ...e.children.flatMap((c) => all(c, name)),
];
const one = (e: Element, path: string): Element =>
  path.split("/").reduce((at, name) => {
    const found = at.children.filter((c) => c.name === name);
    assert.equal(found.length, 1, `one ${name} in ${at.name}`);
    return found[0]!;
  }, e);
const readable = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|apos);/g, (_, c: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[c]!);

/** What an element holds, in the order the standard asks for. Only what a Dutch bank needs. */
const ORDER: Record<string, string[]> = {
  Document: ["CstmrCdtTrfInitn"],
  CstmrCdtTrfInitn: ["GrpHdr", "PmtInf"],
  GrpHdr: ["MsgId", "CreDtTm", "NbOfTxs", "CtrlSum", "InitgPty"],
  PmtInf: [
    "PmtInfId", "PmtMtd", "BtchBookg", "NbOfTxs", "CtrlSum", "PmtTpInf", "ReqdExctnDt", "Dbtr", "DbtrAcct", "DbtrAgt",
    "ChrgBr", "CdtTrfTxInf",
  ],
  CdtTrfTxInf: ["PmtId", "Amt", "Cdtr", "CdtrAcct", "RmtInf"],
};

function assertValid(xml: string, order: SepaOpdracht) {
  const doc = parse(xml);
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain\.001\.001\.03">/);
  const check = (e: Element) => {
    const names = e.children.map((c) => c.name).filter((name, i, list) => name !== list[i - 1]);
    if (ORDER[e.name]) assert.deepEqual(names, ORDER[e.name], e.name);
    if (e.children.length === 0) assert.notEqual(e.text, "", `${e.name} is not empty`);
    e.children.forEach(check);
  };
  check(doc);

  const lengths = { MsgId: 35, PmtInfId: 35, EndToEndId: 35, Nm: 70, Ustrd: 140 };
  for (const [name, longest] of Object.entries(lengths)) {
    for (const { text } of all(doc, name)) {
      assert.ok(readable(text).length <= longest, `${name}: ${text}`);
      assert.match(readable(text), /^[A-Za-z0-9/\-?:().,'+ ]+$/, name);
    }
  }
  const total = (order.betalingen.reduce((sum, b) => sum + b.bedragCents, 0) / 100).toFixed(2);
  const count = String(order.betalingen.length);
  for (const block of ["GrpHdr", "PmtInf"]) {
    const [part] = all(doc, block);
    assert.deepEqual([one(part!, "NbOfTxs").text, one(part!, "CtrlSum").text], [count, total], block);
  }
  const amounts = all(doc, "InstdAmt").map((a) => a.text);
  for (const amount of amounts) assert.match(amount, /^\d+\.\d{2}$/);
  assert.deepEqual(amounts, order.betalingen.map((b) => (b.bedragCents / 100).toFixed(2)));
  const ids = all(doc, "EndToEndId").map((e) => e.text);
  assert.equal(new Set(ids).size, order.betalingen.length, "every payment has its own id");
  return doc;
}

const pay = (v: Partial<SepaBetaling> = {}): SepaBetaling => ({
  id: "0f8fad5bd9cb469fa165708677289501",
  naam: "Chef Een",
  iban: "NL91ABNA0417164300",
  bedragCents: 100_00,
  omschrijving: "Chef en Serve factuur F-1",
  ...v,
});
const order = (betalingen: SepaBetaling[], v: Partial<SepaOpdracht> = {}): SepaOpdracht => ({
  berichtId: "BET-2027-0001",
  opdrachtgeverNaam: "Test Koks B.V.",
  opdrachtgeverIban: "NL13TEST0123456789",
  uitvoerDatum: "2027-01-04",
  aangemaaktOp: new Date("2026-12-22T10:00:00Z"),
  betalingen,
  ...v,
});

test("odd names, long texts and odd amounts give a file by the rules", () => {
  const given = order(
    [
      pay({ naam: "Zoë d'Été-Müller", bedragCents: 1 }),
      pay({ id: "b".repeat(32), naam: "Koks & Co <Oost> \"24/7\"", bedragCents: 1_234_567 }),
      pay({ id: "c".repeat(32), naam: "Łucja Ørsted", omschrijving: `Factuur ${"9".repeat(200)}`, bedragCents: 1005 }),
      pay({ id: "d".repeat(32), naam: `Jan ${"van ".repeat(40)}Dam`, bedragCents: 29 }),
    ],
    { opdrachtgeverNaam: "Chef & Serve" },
  );
  const made = bouwSepaBestand(given);
  assert.ok(made.ok, made.ok ? "" : made.error);
  const doc = assertValid(made.xml, given);

  assert.equal(all(doc, "PmtInf").length, 1);
  assert.equal(one(doc, "CstmrCdtTrfInitn/PmtInf/Dbtr/Nm").text, "Chef en Serve");
  assert.equal(one(doc, "CstmrCdtTrfInitn/PmtInf/DbtrAcct/Id/IBAN").text, "NL13TEST0123456789");
  assert.equal(one(doc, "CstmrCdtTrfInitn/PmtInf/ReqdExctnDt").text, "2027-01-04");
  const names = all(doc, "CdtTrfTxInf").map((t) => readable(one(t, "Cdtr/Nm").text));
  assert.deepEqual(names.slice(0, 3), ["Zoe d'Ete-Muller", "Koks en Co Oost 24/7", "Lucja Orsted"]);
});

test("a name keeps every letter, written as on a bank card", () => {
  const names = {
    "Bjørn Åse Groß": "Bjorn Ase Gross",
    "Şükrü Yıldız": "Sukru Yildiz",
    "Đorđe Þór Æsop": "Dorde Thor AEsop",
    "Noor D’Angelo–Vos": "Noor D'Angelo-Vos",
    "Nguyễn Ánh": "Nguyen Anh",
  };
  const given = order(Object.keys(names).map((naam, i) => pay({ id: String(i).repeat(32), naam })));
  const made = bouwSepaBestand(given);
  assert.ok(made.ok, made.ok ? "" : made.error);
  const written = all(assertValid(made.xml, given), "CdtTrfTxInf").map((t) => readable(one(t, "Cdtr/Nm").text));
  assert.deepEqual(written, Object.values(names));
});

test("our own bank is named by its BIC, and without one the file says so", () => {
  const agent = (bic?: string) => {
    const given = order([pay()], { opdrachtgeverBic: bic });
    const made = bouwSepaBestand(given);
    assert.ok(made.ok);
    return one(assertValid(made.xml, given), "CstmrCdtTrfInitn/PmtInf/DbtrAgt/FinInstnId").children[0]!;
  };
  assert.deepEqual(agent("TESTNL2A").text, "TESTNL2A");
  assert.deepEqual(agent().children[0]!.text, "NOTPROVIDED");
});

test("a name with a letter the bank cannot read stops the file, and the message says whose", () => {
  for (const name of ["Олена", "Олена Smith", "Jan Ωmega"]) {
    const made = bouwSepaBestand(order([pay(), pay({ id: "b".repeat(32), naam: name })]));
    assert.ok(!made.ok, name);
    assert.match(made.error, new RegExp(`De naam van ${name} kan niet in het bankbestand.*Annuleer daarna deze batch`));
  }

  const empty = bouwSepaBestand(order([pay({ omschrijving: "№" })]));
  assert.ok(!empty.ok);
  assert.match(empty.error, /De omschrijving bij Chef Een/);
  const ours = bouwSepaBestand(order([pay()], { opdrachtgeverNaam: " " }));
  assert.ok(!ours.ok);
  assert.match(ours.error, /naam bij onze rekening.*Bedrijfsgegevens/);
});

test("a wrong account, an amount of nothing, two payments with one id or no payment give no file", () => {
  const refused = [
    order([pay({ iban: "NL91ABNA0417163400" })]),
    order([pay({ bedragCents: 0 })]),
    order([pay({ bedragCents: 10.5 })]),
    order([pay(), pay()]),
    order([]),
    order([pay()], { opdrachtgeverIban: "NL13TEST0123456798" }),
  ];
  for (const given of refused) assert.equal(bouwSepaBestand(given).ok, false);
});
