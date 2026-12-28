/**
 * Contact-log timeline — when/how the office last reached a chef or klant. Reads the
 * lightweight `contact_logs` ops log (channel · outcome · note), newest first. Read-only.
 * Null: no such chef or klant, or removed. The caller checks the right of who asks.
 */
import { and, desc, eq, isNull } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs, clients, contactLogs } from "@/lib/db/schema";
import { partOf } from "@/lib/domain/part-of-list";

export async function contactTimeline(args: {
  targetType: "chef" | "client";
  targetId: string;
  limit: number;
}) {
  let name: string | null = null;
  if (args.targetType === "chef") {
    const [c] = await db.select({ name: chefs.fullName }).from(chefs).where(and(eq(chefs.id, args.targetId), isNull(chefs.deletedAt))).limit(1);
    if (!c) return null;
    name = c.name;
  } else {
    const [c] = await db.select({ name: clients.companyName }).from(clients).where(and(eq(clients.id, args.targetId), isNull(clients.deletedAt))).limit(1);
    if (!c) return null;
    name = c.name;
  }

  const entries = await db
    .select({
      channel: contactLogs.channel,
      outcome: contactLogs.outcome,
      note: contactLogs.note,
      at: contactLogs.createdAt,
    })
    .from(contactLogs)
    .where(and(eq(contactLogs.targetType, args.targetType), eq(contactLogs.targetId, args.targetId)))
    .orderBy(desc(contactLogs.createdAt), contactLogs.id)
    .limit(args.limit + 1);

  return { target: { type: args.targetType, id: args.targetId, name }, ...partOf(entries, args.limit) };
}
