/** A chef who chose English reads English on every page of the portal, also what is only read out loud. The forms: chef-english.test.tsx. */
import "./_storage";

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import type { ReactNode } from "react";

import AvailabilityPage from "@/app/(chef)/chef/availability/page";
import BoardPage from "@/app/(chef)/chef/board/page";
import CalendarPage from "@/app/(chef)/chef/calendar/page";
import ReceiptsPage from "@/app/(chef)/chef/declaraties/page";
import DocumentsPage from "@/app/(chef)/chef/documenten/page";
import EarningsPage from "@/app/(chef)/chef/earnings/page";
import InvoicesPage from "@/app/(chef)/chef/facturen/page";
import HoursFormPage from "@/app/(chef)/chef/hours/[placementId]/page";
import HoursPage from "@/app/(chef)/chef/hours/page";
import MoneyPage from "@/app/(chef)/chef/money/page";
import NotificationsPage from "@/app/(chef)/chef/notifications/page";
import OpenPage from "@/app/(chef)/chef/open/page";
import HomePage from "@/app/(chef)/chef/page";
import PrivacyPage from "@/app/(chef)/chef/privacy/page";
import CompletePage from "@/app/(chef)/chef/profile/compleet/page";
import ProfilePage from "@/app/(chef)/chef/profile/page";
import ShiftPage from "@/app/(chef)/chef/shifts/[placementId]/page";
import ShiftsPage from "@/app/(chef)/chef/shifts/page";
import { db } from "@/lib/db/client";
import { notifications } from "@/lib/db/schema";
import { skillTagsByCategory } from "@/lib/domain/skill-tags";
import { amsterdamDayKey } from "@/lib/dutch-time";
import { env } from "@/lib/env";
import { lineIn } from "@/lib/i18n/in-words";
import { LocaleProvider } from "@/lib/i18n/LocaleProvider";

import { useDatabase } from "../_support/db";
import { makeClient, makeHours, makePlacement, makeShift } from "../_support/factories";
import { cookieJar } from "../_support/preload";
import { chefLogin, show, words } from "./_chef-portal";

useDatabase();
const DAY = 86_400_000;
const flags = env as Record<string, unknown>;
const ON = ["I18N_ENABLED", "MONEY_EXPLAINER_ENABLED", "CHEF_OPEN_SHIFTS_ENABLED", "SHIFT_SIGNALS_ENABLED", "PORTAL_QUESTIONS_ENABLED"];
afterEach(() => {
  for (const name of ON) delete flags[name];
  cookieJar.clear();
});

type Page = (props: never) => Promise<ReactNode> | ReactNode;
const inLanguage = async (page: Page, locale: "nl" | "en", params: object = {}) => {
  for (const name of ON) flags[name] = "true";
  cookieJar.set("cs_locale", locale);
  const props = { params: Promise.resolve(params), searchParams: Promise.resolve({}) } as never;
  return show(<LocaleProvider locale={locale}>{await page(props)}</LocaleProvider>);
};
const inEnglish = (page: Page) => inLanguage(page, "en");

const DUTCH = /(?<![\p{L}-])(het|een|je|jij|jouw|niet|geen|nog|voor|naar|wordt|zijn|deze|vandaag|opslaan|bezig|beschikbaar|verleden|mijn|dienst|diensten|uur|komende|eerder|afgelopen|geweest|bevestigd|afgerond|van|met|kan|kun|kantoor|profiel|vul|bij|kies|verplicht|geldig|bewaar|akkoord|gegevens)(?![\p{L}-])/giu;
/** What is on the page, and what a screen reader or a hovering mouse finds there. */
const everything = (html: string) =>
  [words(html), ...[...html.matchAll(/ (?:aria-label|title|placeholder|alt)="([^"]*)"/g)].map((m) => m[1])].join("\n");

const PAGES: Record<string, Page> = {
  "/chef": HomePage,
  "/chef/open": OpenPage,
  "/chef/shifts": ShiftsPage,
  "/chef/availability": AvailabilityPage,
  "/chef/calendar": CalendarPage,
  "/chef/hours": HoursPage,
  "/chef/earnings": EarningsPage,
  "/chef/money": MoneyPage,
  "/chef/facturen": InvoicesPage,
  "/chef/declaraties": ReceiptsPage,
  "/chef/documenten": DocumentsPage,
  "/chef/notifications": NotificationsPage,
  "/chef/board": BoardPage,
  "/chef/privacy": PrivacyPage,
  "/chef/profile": ProfilePage,
  "/chef/profile/compleet": CompletePage,
};

test("no page of the chef mixes Dutch into English", async () => {
  const { chef } = await chefLogin({ skillTags: ["breakfast", "banqueting"] });
  // An offer, a shift to come, and hours in every state.
  const place = async (startsAt: Date, status: "proposed" | "confirmed" | "completed") => {
    const shift = await makeShift({ clientId: (await makeClient()).id, startsAt });
    return { shift, placement: await makePlacement({ shiftId: shift.id, chefId: chef.id, status }) };
  };
  const soon = new Date(Date.now() + 3 * DAY);
  const [offer, planned] = [await place(soon, "proposed"), await place(new Date(soon.getTime() + DAY), "confirmed")];
  const worked = [];
  for (const [i, status] of (["draft", "submitted", "client_signed", "client_rejected", "admin_approved", "admin_rejected", "exported"] as const).entries()) {
    const { shift, placement } = await place(new Date(Date.now() - (i + 2) * DAY), "completed");
    await makeHours({ placementId: placement.id, shiftId: shift.id, chefId: chef.id, clientId: shift.clientId, status });
    worked.push(placement.id);
  }
  const opened: [string, Page, object][] = [
    ...Object.entries(PAGES).map(([address, page]) => [address, page, {}] as [string, Page, object]),
    ...[offer, planned].map((p) => [`/chef/shifts/${p.placement.status}`, ShiftPage, { placementId: p.placement.id }] as [string, Page, object]),
    ...worked.map((placementId, i) => [`/chef/hours/${i}`, HoursFormPage, { placementId }] as [string, Page, object]),
  ];
  const found = (text: string) =>
    [...text.matchAll(DUTCH)].map((m) => text.slice(Math.max(0, m.index - 30), m.index + 40).replace(/\s+/g, " "));
  const mixed: Record<string, string[]> = {};
  for (const [address, page, params] of opened) {
    const dutch = everything(await inLanguage(page, "nl", params));
    assert.ok(found(dutch).length, `${address} has Dutch words in Dutch: ${dutch.slice(0, 300)}`);
    const left = found(everything(await inLanguage(page, "en", params)));
    if (left.length) mixed[address] = left.slice(0, 8);
  }
  assert.deepEqual(mixed, {});
});

test("a skill has a name in English, unless a kitchen says it the same way", () => {
  const same = skillTagsByCategory()
    .flatMap((group) => [group.label, ...group.tags.map((tag) => tag.label)])
    .filter((label) => lineIn("en", label) === label);
  assert.deepEqual(same, ["Fine dining", "À la carte", "Patisserie", "Banqueting", "Events / catering", "Hotel", "Halal"]);
});

test("every day of the calendar says which day it is and whether the chef can work", async () => {
  await chefLogin();
  const html = await inEnglish(AvailabilityPage);
  assert.match(html, / title="Available" aria-label="\w{3},? \d+ \w+: Available"/);
  assert.equal(html.match(/ aria-current="date"/g)?.length, 1);
  assert.match(html, new RegExp(` aria-current="date"[^>]*>${Number(amsterdamDayKey(new Date()).slice(8))}<`));
});

test("the page around the notifications follows the language", async () => {
  const { user } = await chefLogin();
  assert.match(words(await inEnglish(NotificationsPage)), /No new notifications/);
  await db.insert(notifications).values({ userId: user.id, type: "test", title: "Sous-chef", createdAt: new Date(Date.now() - 5 * 60_000) });
  assert.match(words(await inEnglish(NotificationsPage)), /1 new.*Mark all as read.*Unread.*Sous-chef.*5 min ago.*Mark as read/s);
});
