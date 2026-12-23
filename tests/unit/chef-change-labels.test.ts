/** What the office reads about a change a chef asks for is what is stored. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { formatChefChangeValue } from "@/lib/chef-profile-change-labels";
import { formatEuro } from "@/lib/hours-labels";

test("a proposed rate is shown to the cent", () => {
  assert.equal(formatChefChangeValue("hourlyRate", { min: 4250, max: 5275 }), `${formatEuro(4250)} – ${formatEuro(5275)} per uur`);
  assert.match(formatChefChangeValue("hourlyRate", { min: 4250 }), /42,50 – — per uur$/);
});

test("a level is shown in words", () => {
  assert.equal(formatChefChangeValue("vakniveau", "sous_chef"), "Sous-chef");
  assert.doesNotMatch(formatChefChangeValue("vakniveau", "chef_de_partie"), /_/);
});
