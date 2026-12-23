/** The buttons of the shift page: off while the form is on its way. */
import assert from "node:assert/strict";
import { test } from "node:test";

import * as ReactDom from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";

import { stubModule } from "../_support/preload";

const form = { pending: false };
stubModule("react-dom", { ...ReactDom, useFormStatus: () => form });

test("a second click does nothing while the first is on its way", async () => {
  const { SubmitOnce } = await import("@/app/(admin)/admin/business/shifts/[id]/_components/SubmitOnce");
  const html = () => renderToStaticMarkup(<SubmitOnce className="rounded">Plaats bericht</SubmitOnce>);
  assert.equal(html(), '<button type="submit" class="rounded disabled:opacity-50">Plaats bericht</button>');
  form.pending = true;
  assert.match(html(), /<button type="submit" disabled=""/);
});
