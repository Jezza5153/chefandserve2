/** The WhatsApp link behind a phone number, however somebody typed the number. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { whatsAppLink } from "@/lib/phone";

test("a Dutch number opens the chat of that person, also when it is written as 06", () => {
  for (const typed of ["0600000000", "06-00 00 00 00", "+31 6 00000000", "0031600000000", "+31 (0)6 0000 0000", "6 0000 0000"]) {
    assert.equal(whatsAppLink(typed), "https://wa.me/31600000000", typed);
  }
  assert.equal(whatsAppLink("020 000 0000"), "https://wa.me/31200000000");
  assert.equal(whatsAppLink("+32 470 00 00 00"), "https://wa.me/32470000000");
});

test("without a usable number there is no link", () => {
  for (const typed of [null, undefined, "", "0612", "vraag kantoor"]) assert.equal(whatsAppLink(typed), null);
});
