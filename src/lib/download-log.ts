import { and, eq, gt } from "drizzle-orm";
import { NextResponse } from "next/server";

import { recordAuditFromRequest } from "@/lib/audit";
import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";

/**
 * One line in the audit log for a file that leaves the system: who, what and how many rows.
 * Never the content.
 *
 * `required` is for payroll and identity papers: without the line there is no file. The answer
 * is then the response to send instead of the file. `oncePerDay` is for photos that a page loads
 * by the dozen: one line per person per photo per day.
 */
export async function logDownload(args: {
  userId: string;
  resource: string;
  resourceId?: string;
  details?: Record<string, string | number | null>;
  required?: boolean;
  oncePerDay?: boolean;
}): Promise<NextResponse | null> {
  const action = `${args.resource}.downloaded`;
  try {
    if (args.oncePerDay && args.resourceId) {
      const [seen] = await db
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.resource, args.resource),
            eq(auditLog.resourceId, args.resourceId),
            eq(auditLog.action, action),
            eq(auditLog.userId, args.userId),
            gt(auditLog.createdAt, new Date(Date.now() - 24 * 3600_000)),
          ),
        )
        .limit(1);
      if (seen) return null;
    }
    await recordAuditFromRequest({
      userId: args.userId,
      action,
      resource: args.resource,
      resourceId: args.resourceId,
      after: args.details,
    });
    return null;
  } catch (err) {
    console.error(`[download-log] ${args.resource}:`, err instanceof Error ? err.message : "unknown");
    if (!args.required) return null;
    return new NextResponse(
      "De download is gestopt, omdat we niet konden vastleggen wie dit bestand ophaalt. Probeer het zo nog eens.",
      { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } },
    );
  }
}
