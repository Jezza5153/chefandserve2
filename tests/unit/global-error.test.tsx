/** When the frame around every page fails. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import { stubModule } from "../_support/preload";

test("the page stands on its own: plain words, the number of the office, a way back, and no router", async () => {
  stubModule("@/app/globals.css", {});
  const { default: GlobalError } = await import("@/app/global-error");
  const error = Object.assign(new Error('select "iban" failed for Jansen'), { digest: "2811093547" });
  const html = renderToStaticMarkup(<GlobalError error={error} reset={() => {}} />);
  assert.match(html, /^<html lang="nl">.*<body.*<\/html>$/s);
  assert.match(html, /<title>Er ging iets mis/);
  assert.match(html, /role="alert".*Er ging iets mis aan onze kant.*Probeer opnieuw.*href="\/"/s);
  assert.match(html, /href="tel:\+31\d+"/);
  assert.match(html, /Meldcode voor kantoor: 2811093547/);
  assert.doesNotMatch(html, /iban|Jansen/);
});
