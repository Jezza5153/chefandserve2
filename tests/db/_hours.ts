/** Shared by the hours tests: a finished job, and pressing the buttons on a page. */
import { eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { db } from "@/lib/db/client";
import { chefs, clients, shiftHours } from "@/lib/db/schema";

import { makeHours, makeJob, signIn } from "../_support/factories";

type Action = (...args: unknown[]) => Promise<unknown>;

/** A server action anywhere in what a page returned: the button a person would press. */
export function actionOn(page: unknown, name: string): Action {
  const seen = new Set<unknown>();
  const queue = [page];
  while (queue.length) {
    const item = queue.shift();
    if (typeof item === "function" && item.name === name) return item as Action;
    if (!item || typeof item !== "object" || seen.has(item)) continue;
    seen.add(item);
    queue.push(...(Array.isArray(item) ? item : Object.values((item as { props?: object }).props ?? {})));
  }
  throw new Error(`No ${name} on this page`);
}

export function form(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) for (const v of [value].flat()) data.append(key, v);
  return data;
}

/** What a page or mail says, without the markup. */
export function textOf(html: string): string {
  return html
    .replace(/<(script|head)[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/[\s\u00a0]+/g, " ")
    .trim();
}
export const show = (page: unknown) => renderToStaticMarkup(page as ReactElement);
export const read = (page: unknown) => textOf(show(page));

/**
 * A job on Monday 12 October 2026 from 10:00 to 18:00 Dutch time, with an hours row: 224 euro
 * for the chef, 360 euro for the client. `asClient` and `asChef` log in as its two sides.
 */
export async function makeWorkedJob(hours: Partial<typeof shiftHours.$inferInsert> = {}) {
  const job = await makeJob({
    shift: { startsAt: new Date("2026-10-12T08:00:00Z") },
    placement: { status: "completed" },
  });
  const row = await makeHours({
    placementId: job.placement.id,
    shiftId: job.shift.id,
    chefId: job.chef.id,
    clientId: job.client.id,
    ...hours,
  });
  return {
    ...job,
    hours: row,
    asClient: async () => {
      const user = await signIn({ user: { kind: "client" } });
      await db.update(clients).set({ userId: user.id }).where(eq(clients.id, job.client.id));
      return user;
    },
    asChef: async () => {
      const user = await signIn({ user: { kind: "chef" } });
      await db.update(chefs).set({ userId: user.id }).where(eq(chefs.id, job.chef.id));
      return user;
    },
  };
}
