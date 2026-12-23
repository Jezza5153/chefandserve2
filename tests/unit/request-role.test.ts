/** The role in a request: how people read it, and which one a shift may take from it. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { vakniveauEnum } from "@/lib/db/schema";
import { requestRoleLabel, roleForShift } from "@/lib/domain/request-role";

test("people read words, never the word the form stores", () => {
  const words = { chef: "Chef / kok", recruitment: "Werving & selectie", anders: "Weet ik nog niet", sous_chef: "Sous-chef", keukenhulp: "Keukenhulp", host: "Host" };
  for (const [stored, read] of Object.entries(words)) assert.equal(requestRoleLabel(stored), read);
  for (const role of vakniveauEnum.enumValues) assert.doesNotMatch(requestRoleLabel(role), /_|^—$/);
  assert.equal(requestRoleLabel("Zelfstandig werkend kok"), "Zelfstandig werkend kok");
  for (const word of ["constructor", "toString", "__proto__"]) assert.equal(typeof requestRoleLabel(word), "string", word);
  for (const empty of [null, undefined, "", " "]) assert.equal(requestRoleLabel(empty), "—");
});

test("a shift takes over the role of the request form and of the portal", () => {
  for (const source of ["native_request", "client_portal"]) {
    for (const role of vakniveauEnum.enumValues) assert.equal(roleForShift(source, role), role);
  }
});

test("without one clear role the office picks", () => {
  for (const value of ["chef", "recruitment", "anders", "Sous-chef", "", null, undefined]) assert.equal(roleForShift("native_request", value), null);
  for (const source of ["native_contact", "jotform", "manual", "", null, undefined]) assert.equal(roleForShift(source, "bediening"), null);
});
