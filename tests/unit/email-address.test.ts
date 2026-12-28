/** Which text counts as one e-mail address. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { isValidEmail } from "@/lib/forms/validation";

test("an address with a comma or semicolon in it or behind it is refused", () => {
  for (const address of ["kok@test.invalid,", "kok@test.invalid;", "kok@test.invalid, ", "een@test.invalid,twee@test.invalid", "kok;een@test.invalid", "kok@test,invalid"]) {
    assert.equal(isValidEmail(address), false, address);
  }
});

test("addresses that people really have are kept", () => {
  for (const address of [
    "kok@test.invalid",
    " kok@test.invalid ",
    "voor.achter+werk@mail.test.invalid",
    "o'neil_k-1@keuken-noord.test.invalid",
    "info@hotel.amsterdam",
    "a@b.international",
    "chef@m\u00fcnchen.invalid",
  ]) {
    assert.equal(isValidEmail(address), true, address);
  }
});
