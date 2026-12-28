"use server";

import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chefs } from "@/lib/db/schema";
import { countArrivedFiles } from "@/lib/domain/chef-documents";
import { amsterdamDayKey } from "@/lib/dutch-time";
import { requireAuth } from "@/lib/permissions";

const ownChef = async () => {
  const session = await requireAuth();
  const [chef] = await db
    .select({ id: chefs.id, idExpiresAt: chefs.idExpiresAt })
    .from(chefs)
    .where(eq(chefs.userId, session.user.id))
    .limit(1);
  return chef;
};

/** The browser says that a file of this chef has arrived: from now on it counts. */
export async function fileArrived(): Promise<void> {
  const chef = await ownChef();
  if (chef) await countArrivedFiles(chef.id);
}

/** Until when the ID of this chef is valid, as it stands with us: a Dutch day key. */
export async function savedIdDay(): Promise<string | null> {
  const chef = await ownChef();
  return chef?.idExpiresAt ? amsterdamDayKey(chef.idExpiresAt) : null;
}
