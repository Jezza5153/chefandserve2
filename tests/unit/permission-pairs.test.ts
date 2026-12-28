/** The catalogue against the code: no right that nobody can hold, and per page the right it asks for. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { mayOpen, permForRoute, permKeyExists, ROLE_GRANTS } from "@/lib/rbac/catalog";

import { stubModule } from "../_support/preload";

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

test("a planner reads their own messages and changes their own settings, not those of the company", () => {
  for (const right of ["notifications.read", "account.settings"]) assert.ok(ROLE_GRANTS.planner!.includes(right), right);
  for (const right of ["settings.write", "clients.read", "hours.read", "cockpit.read"]) {
    assert.ok(!ROLE_GRANTS.planner!.includes(right), right);
  }
});

test("GATE_MAP knows the right of every office page, also of one that is added later", async () => {
  // Open every page as somebody who may do everything, and note what it asks for. Without a
  // database the page stops at its first query, after the check.
  let asked: (string | null)[] = [];
  const session = { user: { id: "1", kind: "internal", roles: ["owner"], email: "a@test.invalid" } };
  stubModule("@/lib/permissions", {
    ...(await import("@/lib/permissions")),
    requireAuth: async () => (asked.push(null), session),
    requirePermission: async (resource: string, action: string) => (asked.push(`${resource}.${action}`), session),
    hasPermission: async () => true,
  });
  const folder = "src/app/(admin)";
  const pages = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((f) => /(^|\/)page\.tsx$/.test(f));
  assert.ok(pages.length > 50);
  const wrong: string[] = [];
  for (const file of pages) {
    const path = `/${file.replace(/\/page\.tsx$/, "")}`;
    const { default: Page } = await import(`../../${folder}/${file}`);
    asked = [];
    await Promise.resolve(Page({ params: Promise.resolve({}), searchParams: Promise.resolve({}) })).catch(() => undefined);
    const known = permForRoute(path);
    if (asked.length === 0 || asked.some((right) => right !== known)) {
      wrong.push(`${path}: the page asks ${asked.join(" + ")}, GATE_MAP says ${known}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("an address in the office opens only for somebody with the right of that page", () => {
  const planner = new Set(ROLE_GRANTS.planner);
  const owner = new Set(ROLE_GRANTS.owner);
  for (const open of [
    "/admin/planning",
    "/admin/planning?dag=2026-12-22",
    "/admin/business/shifts/7f0c?tab=uren#chefs",
    "/admin/business/chefs/7f0c",
    "/admin/business/inbox/client/7f0c",
    "/admin/business/roster/planbord",
    "/admin/business/spoed",
    "/admin/account/instellingen",
  ]) {
    assert.ok(mayOpen(open, planner), open);
    assert.ok(mayOpen(open, owner), open);
  }
  for (const closed of [
    "/admin/business",
    "/admin/business/clients/7f0c",
    "/admin/business/hours",
    "/admin/business/invoices/7f0c",
    "/admin/business/berichten",
    "/admin/business/shifts/7f0c/dispute",
    "/admin/assistant",
    "/admin/assistant/acties",
    "/admin/assistant/geheugen",
  ]) {
    assert.ok(!mayOpen(closed, planner), closed);
    assert.ok(mayOpen(closed, owner), closed);
  }
  for (const nobody of ["/admin/system", "/admin/system/privacy-requests/7f0c", "/chef/hours", "https://elders.invalid/admin/planning", ""]) {
    assert.ok(!mayOpen(nobody, owner), nobody);
  }
  // A role somebody made: may see the list of chefs, not a profile.
  const reader = new Set(["chefs.read"]);
  assert.ok(mayOpen("/admin/business/chefs", reader));
  for (const detail of ["/admin/business/chefs/7f0c", "/admin/business/chefs/bericht"]) assert.ok(!mayOpen(detail, reader), detail);
});
