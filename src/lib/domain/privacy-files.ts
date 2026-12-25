/** Files in storage, as the privacy requests need them. */
import { ListObjectsV2Command } from "@aws-sdk/client-s3";

import { getR2 } from "@/lib/r2";

export { deleteObject } from "@/lib/r2";

/** Where the packages for one request are kept. */
export const exportFolder = (requestId: string) => `privacy-exports/${requestId}/`;

/**
 * Where the report PDFs of the assistant are kept. No row knows about them: `workers/retention.ts` throws
 * away what is older than two days, and an erasure those with the names of the chefs.
 */
export const reportFolder = (about: "business-kpi" | "chefs" | "clients") => `reports/${about}/`;

/** Every file whose address starts like this. */
export async function listObjects(prefix: string): Promise<string[]> {
  const r2 = getR2();
  if (!r2) throw new Error("R2 not configured");
  const keys: string[] = [];
  let next: string | undefined;
  do {
    const page = await r2.client.send(
      new ListObjectsV2Command({ Bucket: r2.bucket, Prefix: prefix, ContinuationToken: next }),
    );
    for (const file of page.Contents ?? []) if (file.Key) keys.push(file.Key);
    next = page.NextContinuationToken;
  } while (next);
  return keys;
}
