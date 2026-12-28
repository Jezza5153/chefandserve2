"use server";

import { revalidatePath } from "next/cache";

import { clearSupplierBlock } from "@/lib/ai/supplier-block";
import { requirePermission } from "@/lib/permissions";

/** Somebody topped up the credit or fixed the key: the next question tries again. */
export async function retryAssistant(): Promise<void> {
  await requirePermission("assistant", "use");
  await clearSupplierBlock();
  revalidatePath("/admin/assistant");
}
