/** The remarks next to a chef who is suggested for a shift. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { getProfileCompleteness } from "@/lib/domain/profile-completeness";
import { getChefCandidateWarnings } from "@/lib/domain/staffing-intelligence";

test("a chef without a rate is told once, next to what else is missing", () => {
  const completeness = getProfileCompleteness({ vakniveau: "commis" });
  assert.ok(completeness.missingCritical.includes("tarief"));
  const others = completeness.missingCritical.filter((item) => item !== "tarief");
  assert.deepEqual(getChefCandidateWarnings({ availability: "available", completeness }), ["geen tarief", `mist: ${others.join(", ")}`]);
  assert.deepEqual(getChefCandidateWarnings({ availability: "available", completeness: { ...completeness, missingCritical: ["tarief"] } }), ["geen tarief"]);
  assert.deepEqual(getChefCandidateWarnings({ availability: "available", rateCents: 2500 }), []);
});
