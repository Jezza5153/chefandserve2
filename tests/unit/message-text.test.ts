/** What of a message may go to the language model: days and hours, but nothing to reach somebody by. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { withoutContacts } from "@/lib/ai/read-model/message-text";

const clean = (message: string) => withoutContacts(message).text;

test("no way to write a phone number gets through", () => {
  const mobile = ["0612345678", "06-12345678", "06 12 34 56 78", "06.12.34.56.78", "06-12.34.56.78", "06/12345678", "06 - 1234 5678", "0612 345 678"];
  const abroad = ["+31612345678", "+31 (0)6 12345678", "0031 6 12 34 56 78", "+32 470 12 34 56", "+49 (0) 151 1234 5678", "31612345678"];
  const landline = ["020-1234567", "(020) 123 45 67", "020 123 4567", "0515-12 34 56", "010 – 123 45 67"];
  const odd = ["06\u00a012\u00a034\u00a056\u00a078", "06\u200b12345678", "０６１２３４５６７８", "٠٦١٢٣٤٥٦٧٨", "06:12 34 56 78", "06-12-27 10-11", "05-15-09-12-38", "06/12-25-2027", "0615 1230 45", "06-12-2034 56", "06\t1234\t5678", "06·12·34·56·78"];
  for (const number of [...mobile, ...abroad, ...landline, ...odd]) {
    for (const message of [`Bel ${number}`, `tel:${number}, na 17:00`, `Dinsdag 10.00-18.00\n${number}\n2 koks`]) {
      const left = clean(message).replace(/17:00|10\.00-18\.00|2 koks/g, "");
      assert.doesNotMatch(left, /\d/, `${message} → ${left}`);
    }
  }
});

test("no mail address, bank account, BSN or postcode gets through", () => {
  const addresses = ["chef.een@hotel.test", "mailto:chef+een@hotel.test", "andré@hotel.test", "chef (at) hotel.test", "chef @ hotel.test"];
  for (const address of addresses) assert.doesNotMatch(clean(`Mail ${address} even`), /hotel|andr/, address);
  const others = ["NL91 ABNA 0417 1643 00", "NL91ABNA0417164300", "BE68 5390 0754 7034", "123456782", "KvK 12345678"];
  for (const number of others) assert.doesNotMatch(clean(`Nummer ${number}.`), /\d{3}/, number);
  assert.equal(clean("Voorbeeldkade 12, 1234 AB Utrecht"), "Voorbeeldkade 12, <postcode> Utrecht");
  assert.equal(clean("Voorbeeldkade 123 1234AB Utrecht"), "Voorbeeldkade 123 <postcode> Utrecht");
  assert.equal(clean("voorbeeldkade 12, 1234 ab. Tot 1700 op 8-1"), "voorbeeldkade 12, <postcode>. Tot 1700 op 8-1");
});

test("days, hours and numbers of people stay as they were written", () => {
  const lines = [
    "0900 1700 08-01",
    "0600-1400 8-1",
    "08-01-2027 09:00",
    "08-01-2027 17 uur",
    "06-01-2027 10 tot 18 uur",
    "2027-01-08 09:00-17:00",
    "08-01\n09-01\n10-01",
    "8/1 10-18, 9/1 10-18, 10/1 10-18",
    "vrijdag 8 januari 2027 10.00 - 18.00 uur",
    "08-01-27 10-18",
    "08-01-27 10.00-18.00 2 koks",
    "10.00-18.00 12 koks",
    "0900 1700 2 commis",
    "zaal 3 10.00-18.00",
    "09.00-17.00 08 januari",
    "8-1 10-18 9-1 10-18",
    "Voorbeeldstraat 123-125",
  ];
  for (const line of lines) assert.equal(clean(line), line);
  assert.equal(clean("1½ kok"), "1,5 kok");
});

test("our own code keeps who sent it, and nobody when that is not clear", () => {
  assert.deepEqual(withoutContacts("Groet, Een\nT 06-12345678\nEen@Hotel.test.").sender, { email: "een@hotel.test", phone: "+31612345678" });
  const forwarded = "Van: Een <een@hotel.test>\nAan: planning <planning@bureau.test>\n\nMorgen twee koks. 06 12345678 of 020 1234567";
  assert.deepEqual(withoutContacts(forwarded).sender, { email: "een@hotel.test", phone: null });
  assert.deepEqual(withoutContacts("een@hotel.test of twee@hotel.test, 0900 1700 08-01").sender, { email: null, phone: null });
  // A bank account, a day long ago, or a number with hours behind it is no phone number of anybody.
  for (const other of ["nl91 abna 0417 1643 00", "NL 91 ABNA 0417 1643 00", "geboren 01-02-1990", "06 12345678 10-18"]) assert.equal(withoutContacts(other).sender.phone, null, other);
});
