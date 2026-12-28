/** For which chef on which shift the client is told that somebody is lent out. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { env } from "@/lib/env";
import { LENDING_NOTICE, lendingNotice } from "@/lib/lending-notice";

const flags = env as Record<string, unknown>;
beforeEach(() => void (flags.WAADI_NOTICE_ENABLED = "true"));
afterEach(() => void delete flags.WAADI_NOTICE_ENABLED);

const on = (startsAt: string, employmentType: string | null = "payroll") =>
  lendingNotice({ startsAt: new Date(startsAt), employmentType });

test("it holds for shifts that start in 2027, by the Dutch clock", () => {
  assert.equal(on("2026-12-31T22:30:00Z"), null); // 23:30 on 31 December
  assert.equal(on("2026-12-31T23:30:00Z"), LENDING_NOTICE); // 00:30 on 1 January
  assert.equal(on("2027-06-01T10:00:00Z"), LENDING_NOTICE);
});

test("a chef who only sends invoices is not called lent out; the others are", () => {
  assert.equal(on("2027-02-01T10:00:00Z", "zzp"), null);
  assert.equal(on("2027-02-01T10:00:00Z", "both"), LENDING_NOTICE);
  assert.equal(on("2027-02-01T10:00:00Z", null), LENDING_NOTICE);
});

test("nobody reads it before the office switches it on", () => {
  delete flags.WAADI_NOTICE_ENABLED;
  assert.equal(on("2027-02-01T10:00:00Z"), null);
});
