/** Where a visitor came from: what we keep, and above all what we do not. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { originText } from "@/lib/domain/origin-label";
import { cleanOrigin, readOrigin } from "@/lib/origin";
import { publicPages } from "@/lib/seo-pages";

const SITE = "https://www.test.invalid";

test("the first page, the site before it and the names of our advert are kept", () => {
  assert.deepEqual(
    readOrigin(`${SITE}/chef-inhuren?utm_source=Google&utm_medium=cpc&utm_campaign=hotels-zomer_2027`, "https://www.google.nl/"),
    { landing: "/chef-inhuren", referrer: "google.nl", utm_source: "google", utm_medium: "cpc", utm_campaign: "hotels-zomer_2027" },
  );
  assert.deepEqual(readOrigin(`${SITE}/`, ""), { landing: "/" });
  assert.deepEqual(readOrigin(`${SITE}/chef-inhuren/`, ""), { landing: "/chef-inhuren" });
  for (const path of Object.keys(publicPages)) assert.equal(readOrigin(SITE + path, "")?.landing, path);
});

test("search words, click ids, codes and the rest of an address are never read", () => {
  const kept = readOrigin(
    `${SITE}/chef-inhuren?q=kok+voor+anna&utm_term=anna+jansen&utm_content=knop&utm_id=12&gclid=Cj0abc&fbclid=xyz&code=geheim#anna`,
    "https://user:geheim@zoek.test.example:8443/zoek/anna-jansen?q=kok+anna+jansen#deel",
  );
  assert.deepEqual(kept, { landing: "/chef-inhuren", referrer: "zoek.test.example" });
});

test("a page outside the public site is left out, with the code in its address", () => {
  for (const path of ["/recover/password/geheime-code", "/chef/hours", "/admin", "/bestaat-niet", "/privacy-chef", "/chef-inhuren/anna"]) {
    assert.equal(readOrigin(`${SITE}${path}?token=geheim`, ""), null, path);
  }
  assert.deepEqual(readOrigin(`${SITE}/login`, "https://google.nl/"), { referrer: "google.nl" });
});

test("after a full load inside the site the visit began on the page before", () => {
  assert.deepEqual(readOrigin(`${SITE}/horeca-personeel-aanvragen`, `${SITE}/contact-us?utm_source=nieuwsbrief&q=anna`), {
    landing: "/contact-us",
    utm_source: "nieuwsbrief",
  });
  assert.equal(readOrigin(`${SITE}/horeca-personeel-aanvragen`, `${SITE}/login`), null);
  // The portal has its own host, but it is not another site.
  assert.deepEqual(readOrigin(`${SITE}/contact-us`, "https://app.test.invalid/"), { landing: "/contact-us" });
});

test("a value that can point to a person is not the name of an advert", () => {
  const personal = [
    "anna@test.example", "anna%40test.example", "0612345678", "06-12-34-56-78", "+31612345678", "klant_1234567",
    "Anna Jansen", "d41d8cd98f00b204e9800998ecf8427e", "a".repeat(41), "", "<script>", "é",
  ];
  for (const value of personal) {
    for (const key of ["utm_source", "utm_medium", "utm_campaign"]) assert.equal(cleanOrigin({ [key]: value }), null, value);
  }
  for (const name of ["zomer", "actie-2026-12-22", "winter_2026-2027", "a".repeat(40)]) {
    assert.deepEqual(cleanOrigin({ utm_campaign: name }), { utm_campaign: name });
  }
});

test("the site before ours is the name of a site and nothing else", () => {
  for (const wrong of [
    "192.0.2.7", "[2001:db8::7]", "localhost", "google.nl/zoek", "https://google.nl", "anna@google.nl", "google .nl", ".nl",
    "a.".repeat(60) + "nl", "test.invalid", "www.test.invalid", "app.test.invalid", "1234567890.reclame.example",
  ]) {
    assert.equal(cleanOrigin({ referrer: wrong }), null, wrong);
  }
  assert.deepEqual(cleanOrigin({ referrer: "WWW.Google.NL" }), { referrer: "google.nl" });
  assert.deepEqual(cleanOrigin({ referrer: "nottest.invalid" }), { referrer: "nottest.invalid" });
  for (const none of ["", "about:blank", "geen adres"]) assert.deepEqual(readOrigin(`${SITE}/`, none), { landing: "/" });
});

test("whatever is sent in, only what we know comes out, and nothing fails", () => {
  const long = "a".repeat(1_000_000);
  for (const raw of [
    undefined, null, "", "chef-inhuren", 7, true, [], ["/chef-inhuren"], {}, () => "/", new Map([["landing", "/"]]),
    { landing: { path: "/" }, referrer: ["google.nl"], utm_source: 7, how: null },
    { landing: long, referrer: long, utm_campaign: long, how: long },
    { landing: "constructor", how: "toString" },
    { landing: "//", how: "zomaar", ip: "192.0.2.7", browser: "x", utm_term: "anna" },
  ]) {
    assert.equal(cleanOrigin(raw), null);
  }
  const kept = cleanOrigin({ landing: "/contact-us", how: "google", email: "anna@test.example", at: "2026-12-22" });
  assert.deepEqual(kept, { landing: "/contact-us", how: "google" });
  assert.equal(originText(kept), "pagina Contact us, gevonden via: Google");
});
