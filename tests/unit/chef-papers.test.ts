/** Which papers of a chef count, and until which day. */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  countingTypes,
  idWithOffice,
  paperState,
  type DocumentStatus,
  type DocumentType,
  type Paper,
} from "@/lib/domain/chef-papers";
import { parseDutchDateTime } from "@/lib/dutch-time";

const paper = (type: DocumentType, status: DocumentStatus = "uploaded", lastDay?: string): Paper => ({
  type,
  status,
  expiresAt: lastDay ? parseDutchDateTime(lastDay, "12:00") : null,
});
const TODAY = "2027-02-10";
const counting = (papers: Paper[], onlyChecked = false, today = TODAY) =>
  [...countingTypes(papers, today, { onlyChecked })].sort();

test("a copy counts as soon as it is there, until the office wants to see it first", () => {
  const both = [paper("id_copy_front"), paper("id_copy_back", "needs_review")];
  assert.deepEqual(counting(both), ["id_copy_back", "id_copy_front"]);
  assert.deepEqual(counting(both, true), []);
  assert.deepEqual(counting([paper("id_copy_front", "verified"), both[1]!], true), ["id_copy_front"]);
});

test("a refused paper counts nowhere, also with a good one of another kind beside it", () => {
  const papers = [paper("id_copy_front", "rejected"), paper("certificate", "verified")];
  assert.deepEqual(counting(papers), ["certificate"]);
  assert.deepEqual(counting(papers, true), ["certificate"]);
  // The next try counts again.
  assert.deepEqual(counting([...papers, paper("id_copy_front")]), ["certificate", "id_copy_front"]);
});

test("one approved page of a passport is front and back, one that nobody saw is not", () => {
  assert.deepEqual(counting([paper("id_document", "verified")]), ["id_copy_back", "id_copy_front", "id_document"]);
  assert.deepEqual(counting([paper("id_document")]), ["id_document"]);
  assert.deepEqual(counting([paper("id_document", "rejected")]), []);
  assert.deepEqual(counting([paper("id_document", "verified", "2027-02-09")]), []);
});

test("a paper counts through its last Dutch day, also around the change of the clock", () => {
  for (const [day, next] of [["2027-03-31", "2027-04-01"], ["2027-10-25", "2027-10-26"], ["2027-03-28", "2027-03-29"], ["2027-10-31", "2027-11-01"]] as const) {
    const passport = paper("id_document", "verified", day);
    assert.equal(paperState(passport, day), "approved", day);
    assert.ok(counting([passport], true, day).includes("id_copy_back"), day);
    assert.equal(paperState(passport, next), "expired", next);
    assert.deepEqual(counting([passport], false, next), [], next);
  }
  // The nightly job marked it already.
  assert.equal(paperState(paper("certificate", "expired"), TODAY), "expired");
});

test("a copy of an ID waits for the office only as long as it does not count", () => {
  const waits = (papers: Paper[], onlyChecked: boolean) =>
    idWithOffice(papers, countingTypes(papers, TODAY, { onlyChecked }), TODAY);
  const both = [paper("id_copy_front"), paper("id_copy_back")];
  assert.equal(waits(both, false), false);
  assert.equal(waits(both, true), true);
  assert.equal(waits(both.slice(0, 1), true), false, "the back is still missing");
  // Nobody knows yet whether this is a passport.
  assert.equal(waits([paper("id_document")], false), true);
  assert.equal(waits([paper("id_document", "verified")], true), false);
  assert.equal(waits([paper("id_document", "rejected")], true), false);
  assert.equal(waits([], true), false);
});
