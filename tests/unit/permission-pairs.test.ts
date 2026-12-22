/** A right the code asks for but the catalogue does not know can be given to nobody. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { permKeyExists, ROLE_GRANTS } from "@/lib/rbac/catalog";

const SHAPES = [
  /\brequirePermission\(\s*"([^"]+)",\s*"([^"]+)"/g,
  /\bhasPermission\(\s*[^"()]+,\s*"([^"]+)",\s*"([^"]+)"/g,
  /\bpermission:\s*\{\s*resource:\s*"([^"]+)",\s*action:\s*"([^"]+)"/g,
];

/** Every right asked for in src, with the files that ask for it. */
function askedRights(): Map<string, Set<string>> {
  const asked = new Map<string, Set<string>>();
  for (const name of readdirSync("src", { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(name)) continue;
    const text = readFileSync(join("src", name), "utf8");
    for (const [, resource, action] of SHAPES.flatMap((shape) => [...text.matchAll(shape)])) {
      const key = `${resource}.${action}`;
      asked.set(key, (asked.get(key) ?? new Set()).add(name));
    }
  }
  return asked;
}

test("every right the code asks for is in the catalogue", () => {
  const asked = askedRights();
  for (const seen of ["payroll.write", "payroll.pay", "invoices.write", "hours.read"]) {
    assert.ok(asked.has(seen), `the scan no longer finds ${seen}`);
  }
  const unknown = [...asked].filter(([key]) => !permKeyExists(key)).map(([key, files]) => [key, ...files]);
  assert.deepEqual(unknown, []);
});

test("the owner may bill and pay, the planner may not", () => {
  for (const right of ["payroll.write", "payroll.pay", "invoices.write"]) {
    assert.ok(ROLE_GRANTS.owner!.includes(right), right);
    assert.ok(!ROLE_GRANTS.planner!.includes(right), right);
  }
});
