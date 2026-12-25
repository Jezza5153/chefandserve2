/** The number a chef can call: a real one, or none at all with another way to reach the office. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderToStaticMarkup } from "react-dom/server";

import { ChefHelp } from "@/components/chef/ChefHelp";
import { MAARTEN_PHONE, urgentCopy } from "@/lib/cancellation-severity";
import { officePhone, realPhone, site } from "@/lib/site";

test("without a setting the published office number is used", () => {
  assert.equal(officePhone(""), site.phone);
  assert.equal(MAARTEN_PHONE, site.phone);
});

test("a number from the settings wins, whatever way it is written", () => {
  assert.equal(officePhone("+31 (0)20 555 01 23"), "+31205550123");
  assert.equal(officePhone("020-555 01 23"), "0205550123");
});

for (const example of ["+31612345678", "06-12345678", "06 12 34 56 78", "020-1234567", "0600000000", "06", "bel ons"]) {
  test(`"${example}" is never shown to a chef`, () => {
    assert.equal(realPhone(example), null);
    assert.equal(officePhone(example), site.phone);
    assert.equal(officePhone(example, example), null);
  });
}

test("cancelling on the day itself: a call button, or mail when no number is known", () => {
  assert.equal(urgentCopy("urgent").showCallCta, true);
  const without = urgentCopy("urgent", "");
  assert.equal(without.showCallCta, false);
  assert.match(without.warning!, new RegExp(`Mail .*${site.email}.*bevestigingsmail`));
});

test("the help block links to the phone, or to mail when no number is known", () => {
  const known = renderToStaticMarkup(<ChefHelp />);
  assert.ok(known.includes(`href="tel:${site.phone}"`));
  assert.equal(known.match(/tel:[^"]*/g)!.length, 1);

  const unknown = renderToStaticMarkup(<ChefHelp phone={null} />);
  assert.ok(!unknown.includes("tel:"));
  assert.ok(!/Bel (of app )?Maarten/.test(unknown));
  assert.ok(unknown.includes(`href="mailto:${site.email}"`));
  assert.match(unknown, /antwoord op je bevestigingsmail/i);
});
