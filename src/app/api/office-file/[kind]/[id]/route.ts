/**
 * GET /api/office-file/<kind>/<id>: a file from somebody else's dossier, for the office.
 *
 * `client-document` (the RI&E and other papers of a client), `chef-invoice` (the invoice a zzp
 * chef sent in) and `receipt` (the receipt with an expense claim). Each asks the right of the page
 * that shows it, leaves one line in the audit log and redirects to a link that lasts 15 minutes.
 * Papers of a chef go through /api/chef-document/[id].
 */
import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { db } from "@/lib/db/client";
import { chefExpenseClaims, chefInvoices, clientDocuments } from "@/lib/db/schema";
import { logDownload } from "@/lib/download-log";
import { hasPermission } from "@/lib/permissions";
import { getDownloadUrl, r2IsConfigured } from "@/lib/r2";

export const dynamic = "force-dynamic";

const KINDS = {
  "client-document": {
    right: ["clients", "write"],
    resource: "client_documents",
    find: (id: string) =>
      db
        .select({ key: clientDocuments.r2Key })
        .from(clientDocuments)
        .where(and(eq(clientDocuments.id, id), isNull(clientDocuments.deletedAt))),
  },
  "chef-invoice": {
    right: ["cockpit", "read"],
    resource: "chef_invoices",
    find: (id: string) => db.select({ key: chefInvoices.invoiceR2Key }).from(chefInvoices).where(eq(chefInvoices.id, id)),
  },
  receipt: {
    right: ["cockpit", "read"],
    resource: "chef_expense_claims",
    find: (id: string) =>
      db.select({ key: chefExpenseClaims.receiptR2Key }).from(chefExpenseClaims).where(eq(chefExpenseClaims.id, id)),
  },
} as const;

export async function GET(_req: Request, ctx: { params: Promise<{ kind: string; id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return new NextResponse("Unauthorized", { status: 401 });

  const { kind, id } = await ctx.params;
  const source = Object.hasOwn(KINDS, kind) ? KINDS[kind as keyof typeof KINDS] : null;
  if (!source || !z.string().uuid().safeParse(id).success || !r2IsConfigured()) {
    return new NextResponse("Not Found", { status: 404 });
  }
  const [resource, action] = source.right;
  if (!(await hasPermission(session, resource, action))) return new NextResponse("Forbidden", { status: 403 });

  const [file] = await source.find(id);
  if (!file?.key) return new NextResponse("Not Found", { status: 404 });

  await logDownload({ userId: session.user.id, resource: source.resource, resourceId: id });
  const answer = NextResponse.redirect(await getDownloadUrl(file.key), 302);
  answer.headers.set("Cache-Control", "no-store");
  return answer;
}
