/**
 * The papers of all chefs that need somebody: the ones the office has to look at, and the ones that
 * run out. The office page, its number on the first page and the assistant all read them here, so
 * they never say something different.
 */
import { and, asc, eq, inArray, isNull, lt, lte, ne, not, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefDocuments, chefs } from "@/lib/db/schema";
import { bookedShifts } from "@/lib/domain/chef-availability";
import {
  DOCUMENT_LABELS,
  ID_COPIES,
  needsCheck,
  paperState,
  type DocumentStatus,
  type DocumentType,
} from "@/lib/domain/chef-papers";
import { addDaysToKey, amsterdamDayKey, amsterdamMidnightUtc, daysBetweenKeys } from "@/lib/dutch-time";

/** A shift this soon puts a chef on top of the list. */
export const SOON_DAYS = 14;

const TO_CHECK = (Object.keys(DOCUMENT_LABELS) as DocumentType[]).filter(needsCheck);

export type DocumentToCheck = {
  documentId: string;
  chefId: string;
  chef: string;
  type: DocumentType;
  /** Whole days since it came in. */
  waiting: number;
  /** The first shift of this chef within SOON_DAYS. */
  nextShift: Date | null;
};

/** Chefs who left (archived): nobody has to look at their papers any more. */
const here = ne(chefs.status, "archived");

/** Every paper that waits for the office: chefs with a shift soon first, then what waits longest. */
export async function documentsToCheck(): Promise<DocumentToCheck[]> {
  const today = amsterdamDayKey(new Date());
  const waiting = (
    await db
      .select({
        documentId: chefDocuments.id,
        chefId: chefs.id,
        chef: chefs.fullName,
        type: chefDocuments.type,
        status: chefDocuments.status,
        expiresAt: chefDocuments.expiresAt,
        createdAt: chefDocuments.createdAt,
      })
      .from(chefDocuments)
      .innerJoin(chefs, eq(chefs.id, chefDocuments.chefId))
      .where(
        and(
          isNull(chefDocuments.deletedAt),
          isNull(chefs.deletedAt),
          here,
          inArray(chefDocuments.type, TO_CHECK),
          inArray(chefDocuments.status, ["uploaded", "needs_review"]),
        ),
      )
      .orderBy(asc(chefDocuments.createdAt), asc(chefDocuments.id))
  ).filter((doc) => paperState(doc, today) === "open");

  const shifts = await bookedShifts([...new Set(waiting.map((d) => d.chefId))], today, addDaysToKey(today, SOON_DAYS));
  const next = new Map<string, Date>();
  for (const { chefId, startsAt } of shifts) if (!next.has(chefId)) next.set(chefId, startsAt);

  return waiting
    .map(({ documentId, chefId, chef, type, createdAt }) => ({
      documentId,
      chefId,
      chef,
      type,
      waiting: daysBetweenKeys(amsterdamDayKey(createdAt), today),
      nextShift: next.get(chefId) ?? null,
    }))
    .sort((a, b) => Number(!a.nextShift) - Number(!b.nextShift));
}

/**
 * A paper whose last day still matters: not deleted, not refused, of a chef we have, and not an ID of
 * which the office checked a newer one. The query needs `chefs` in it.
 */
export const lastDayMatters = and(
  isNull(chefDocuments.deletedAt),
  ne(chefDocuments.status, "rejected"),
  isNull(chefs.deletedAt),
  not(
    and(
      inArray(chefDocuments.type, [...ID_COPIES]),
      sql`coalesce(${chefs.idExpiresAt} > (${chefDocuments.expiresAt} at time zone 'Europe/Amsterdam')::date, false)`,
    )!,
  ),
)!;

export type DocumentRunningOut = {
  chefId: string;
  chef: string;
  type: DocumentType;
  /** Null: only the date on the chef, without a copy that says so. */
  status: DocumentStatus | null;
  /** A Dutch day key. On this day it still counts. */
  lastDay: string;
  /** Below 0 it is over. */
  daysLeft: number;
};

/** What ran out or does so within `days`, the first one first. */
export async function documentsRunningOut(days: number): Promise<DocumentRunningOut[]> {
  const today = amsterdamDayKey(new Date());
  const until = addDaysToKey(today, days);
  const [papers, dates] = await Promise.all([
    db
      .select({
        chefId: chefs.id,
        chef: chefs.fullName,
        type: chefDocuments.type,
        status: chefDocuments.status,
        expiresAt: chefDocuments.expiresAt,
      })
      .from(chefDocuments)
      .innerJoin(chefs, eq(chefs.id, chefDocuments.chefId))
      .where(and(lastDayMatters, here, lt(chefDocuments.expiresAt, amsterdamMidnightUtc(addDaysToKey(until, 1))))),
    db
      .select({ chefId: chefs.id, chef: chefs.fullName, lastDay: chefs.idExpiresAt })
      .from(chefs)
      .where(and(isNull(chefs.deletedAt), here, lte(chefs.idExpiresAt, until))),
  ]);
  const found: Omit<DocumentRunningOut, "daysLeft">[] = papers.map(({ expiresAt, ...paper }) => ({
    ...paper,
    lastDay: amsterdamDayKey(expiresAt!),
  }));
  const withCopy = new Set(found.filter((p) => ID_COPIES.includes(p.type)).map((p) => `${p.chefId} ${p.lastDay}`));
  for (const { chefId, chef, lastDay } of dates) {
    if (!withCopy.has(`${chefId} ${lastDay}`)) found.push({ chefId, chef, type: "id_document", status: null, lastDay: lastDay! });
  }
  return found
    .map((paper) => ({ ...paper, daysLeft: daysBetweenKeys(today, paper.lastDay) }))
    .sort((a, b) => a.daysLeft - b.daysLeft || a.chef.localeCompare(b.chef, "nl") || a.type.localeCompare(b.type));
}
