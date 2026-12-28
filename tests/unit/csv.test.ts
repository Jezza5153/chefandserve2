/** One CSV form for the whole app: it opens right in Excel and text stays text. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { csvDownload, toCsv } from "@/lib/csv";

test("text that Excel would run as a formula stays text", () => {
  for (const start of ["=", "+", "-", "@"]) {
    assert.equal(toCsv(["naam"], [[`${start}1+1`]]), `\uFEFFnaam\r\n'${start}1+1\r\n`);
  }
  for (const start of ["\t", "\r", "\n"]) {
    assert.equal(toCsv(["naam"], [[`${start}=1`]]), `\uFEFFnaam\r\n"'${start}=1"\r\n`);
  }
});

test("quotes, line breaks and separators stay inside their own cell", () => {
  assert.equal(
    toCsv(["a", "b"], [['Bar "De Punt"; hal, 2', "regel 1\nregel 2"]]),
    '\uFEFFa;b\r\n"Bar ""De Punt""; hal, 2";"regel 1\nregel 2"\r\n',
  );
});

test("amounts and numbers stay numbers, also below zero", () => {
  assert.equal(
    toCsv(["x"], [[{ cents: -12_350 }, { cents: 5 }, -3, 21, 9.5, null, undefined, ""]]),
    "\uFEFFx\r\n-123,50;0,05;-3;21;9,5;;;\r\n",
  );
});

test("the file starts with the mark that makes Excel read accents", async () => {
  const answer = csvDownload("facturen.csv", ["naam"], [["Café Zoë"]]);
  const bytes = new Uint8Array(await answer.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(new TextDecoder().decode(bytes), /Café Zoë/);
  assert.match(answer.headers.get("content-disposition")!, /attachment; filename="facturen\.csv"/);
  assert.equal(answer.headers.get("cache-control"), "no-store");
});
