/** The page with the general terms, the version that counts, and what a preview of the mail shows the office. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import { sampleProps } from "@/app/(admin)/admin/system/emails/_samples";
import TermsPage from "@/app/algemene-voorwaarden/page";
import { ShiftConfirmedClientEmail } from "@/emails/ShiftConfirmedClientEmail";
import { rateText, TERMS } from "@/lib/terms";

const words = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
const page = () => words(renderToStaticMarkup(<TermsPage />));

test("the terms say which version they are and since when", () => {
  assert.match(page(), /Versie 1\.0 — geldig vanaf 26 mei 2026/);
});

test("another article is another version", () => {
  const articles = page().replace(/Versie \S+ — geldig vanaf \d+ \S+ \d{4}/, "");
  const print = createHash("sha256").update(articles).digest("hex").slice(0, 16);
  assert.deepEqual(
    { version: TERMS.version, validFrom: TERMS.validFrom, print },
    { version: "1.0", validFrom: "2026-05-26", print: "07457896ea62067b" },
    "The text of the terms changed. Give TERMS in src/lib/terms.ts a new version and date, then put all three here. " +
      "Only the look of the page changed, not a word? Then only the last one.",
  );
});

test("a rate is written in euros per hour, without VAT", () => {
  assert.equal(rateText(4500).replace(/\u00a0/g, " "), "€ 45,00 per uur, exclusief btw");
});

test("the office can read the proposed mail before anybody gets it", () => {
  const read = (sample: "shift-confirmed-client" | "shift-confirmed-client-proposal") =>
    words(renderToStaticMarkup(<ShiftConfirmedClientEmail {...sampleProps[sample]} />));
  const extra = /45,00 per uur|algemene voorwaarden van toepassing \(versie 1\.0\)|Annuleren:|Waadi/g;
  assert.equal(read("shift-confirmed-client-proposal").match(extra)?.length, 4);
  assert.doesNotMatch(read("shift-confirmed-client"), extra);
  assert.doesNotMatch(read("shift-confirmed-client-proposal"), /toeslag/i);
});
