/** The office menu against the pages themselves: nothing missing, the same rights, easy to find. */
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";

import { currentItem, findPages, menuFor, phoneTabs } from "@/components/admin/menu";
import { CATALOG, ROLE_GRANTS } from "@/lib/rbac/catalog";

import { stubModule } from "../_support/preload";

const ALL = menuFor(new Set(CATALOG.map((p) => p.key)));
const items = ALL.flatMap((group) => group.items);

/** Pages somebody reaches in another way than through the menu, and how. */
const NOT_IN_MENU: Record<string, string> = {
  "/admin": "sends everybody on to their own first page",
  "/admin/account/setup": "first steps of a new colleague",
  "/admin/account/setup/2fa": "first steps of a new colleague",
  "/admin/account/setup/codes": "first steps of a new colleague",
  "/admin/account/2fa/disable": "button on the 2FA page",
  "/admin/assistant/acties": "link on Assistent",
  "/admin/assistant/geheugen": "link on Assistent",
  "/admin/business/chefs/new": "button on Chefs",
  "/admin/business/chefs/uitnodigen": "button on Chefs, for the chefs ticked there",
  "/admin/business/clients/new": "button on Klanten, and in the form for a new shift",
  "/admin/business/shifts/new": "button on Diensten",
  "/admin/business/templates/new": "button on Vaste diensten",
  "/admin/system/privacy-requests/new": "button on Privacyverzoeken",
  "/admin/system/users/new": "button on Gebruikers",
};

const FOLDER = "src/app/(admin)";
const pages = readdirSync(FOLDER, { recursive: true, encoding: "utf8" })
  .filter((file) => /(^|\/)page\.tsx$/.test(file))
  .map((file) => ({ file, path: `/${file.replace(/\/page\.tsx$/, "")}` }));

test("every office page is in the menu, belongs to a list that is, or has another way in", () => {
  const inMenu = new Set(items.map((item) => item.href));
  const lost = pages
    .map((page) => page.path)
    .filter((path) => !inMenu.has(path) && !(path in NOT_IN_MENU))
    .filter((path) => !(path.includes("/[") && inMenu.has(path.slice(0, path.indexOf("/[")))));
  assert.deepEqual(lost, []);

  const real = new Set(pages.map((page) => page.path));
  assert.deepEqual([...inMenu].filter((path) => !real.has(path)), [], "links to a page that does not exist");
  assert.equal(inMenu.size, items.length, "a page stands in the menu once");
  assert.deepEqual(Object.keys(NOT_IN_MENU).filter((path) => !real.has(path) || inMenu.has(path)), []);
});

test("the menu asks for the same right as the page", async () => {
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
  const wrong: string[] = [];
  for (const { file, path } of pages) {
    const item = items.find((other) => other.href === path);
    if (!item) continue;
    const { default: Page } = await import(`../../${FOLDER}/${file}`);
    asked = [];
    await Promise.resolve(Page({ params: Promise.resolve({}), searchParams: Promise.resolve({}) })).catch(() => undefined);
    if (asked.length === 0 || asked.some((right) => right !== item.right)) {
      wrong.push(`${path}: menu ${item.right}, page ${asked.join(" + ")}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("seven groups in the order of a working day; the technical one is not for the office", () => {
  const office = ["Vandaag", "Planning", "Mensen", "Uren & geld", "Berichten", "Inzicht", "Instellingen"];
  assert.deepEqual(menuFor(new Set(ROLE_GRANTS.owner)).map((group) => group.label), office);
  assert.deepEqual(ALL.map((group) => group.label), [...office, "Systeem"]);
  assert.deepEqual(menuFor(new Set()), [], "nobody who is still setting up the account");
});

test("a page is found by its name and by the words staff use", () => {
  const first = (typed: string) => findPages(ALL, typed)[0]?.label;
  const cases: Record<string, string> = {
    fact: "Facturen",
    factuur: "Facturen",
    uren: "Uren",
    loon: "Payroll",
    salaris: "Payroll",
    dashboard: "Vandaag",
    ziek: "Planning",
    shift: "Diensten",
    template: "Vaste diensten",
    hotel: "Klanten",
    koks: "Chefs",
    paspoort: "Chefs",
    nakijken: "Documenten te controleren",
    contactpersoon: "Contactpersonen",
    sepa: "Betalingen",
    verlof: "Vakantie & declaraties",
    bonnetjes: "Vakantie & declaraties",
    aanvraag: "Inbox",
    tarief: "Tarieven",
    zondag: "Toeslagen",
    collega: "Team",
    iban: "Bedrijfsgegevens",
    kvk: "Bedrijfsgegevens",
    wachtw: "Wachtwoord wijzigen",
    "ZZP fact": "Zzp-facturen",
    KOPIËREN: "Vaste diensten",
    "e-mail": "Berichten",
    email: "Berichten",
    "zzp'er": "Chefs",
    // Longer than the word in the list.
    loonstrook: "Payroll",
    ziekmelding: "Planning",
    vakantiedagen: "Vakantie & declaraties",
    feestdagen: "Toeslagen",
  };
  assert.deepEqual(Object.fromEntries(Object.keys(cases).map((typed) => [typed, first(typed)])), cases);

  assert.deepEqual(findPages(ALL, "bericht").map((item) => item.label).slice(0, 2), ["Berichten", "Groepsbericht"]);
  // Such a longer word only counts when nothing else fits: "week" is no answer to "weekend".
  assert.deepEqual(findPages(ALL, "weekend").map((item) => item.label), ["Toeslagen"]);
  assert.deepEqual(findPages(ALL, "xyzzy"), []);
  assert.deepEqual(findPages(ALL, "  "), []);
  // Only pages somebody may open.
  assert.deepEqual(findPages(menuFor(new Set(ROLE_GRANTS.planner)), "loon"), []);
});

test("a page without a place in the menu marks the list it belongs to", () => {
  const at = (path: string) => currentItem(ALL, path)?.label;
  assert.equal(at("/admin/business"), "Vandaag");
  assert.equal(at("/admin/business/chefs"), "Chefs");
  assert.equal(at("/admin/business/chefs/123"), "Chefs");
  assert.equal(at("/admin/business/chefs/bericht"), "Groepsbericht");
  assert.equal(at("/admin/business/shifts/123/dispute"), "Diensten");
  assert.equal(at("/admin/business/roster/planbord"), "Planbord");
  assert.equal(at("/admin/account/setup"), undefined);
});

test("the bar on a phone: what somebody lacks makes room for the next useful page", () => {
  const tabs = (rights: string[]) => phoneTabs(menuFor(new Set(rights))).map((item) => item.label);
  const owner = ROLE_GRANTS.owner!;
  assert.deepEqual(tabs(owner), ["Vandaag", "Planning", "Uren", "Berichten"]);
  assert.deepEqual(tabs(owner.filter((right) => right !== "hours.read")), ["Vandaag", "Planning", "Berichten", "Inbox"]);
  assert.deepEqual(tabs(ROLE_GRANTS.planner!), ["Planning", "Inbox", "Rooster", "Chefs"]);
  assert.deepEqual(tabs(["forms.write", "reminders.write"]), ["Herinneringen", "Formulieren"]);
});
