/**
 * Minimal R2 (S3-compatible) list and delete for workers — standalone, no Next.js deps.
 * Used by the retention worker to purge the files of what passed its retention window.
 * Without R2 env both throw: the worker then leaves the rows that point to a file.
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

import type { Store } from "./_backup";

let cached: { client: S3Client; bucket: string } | null | undefined;

export function getWorkerR2(): { client: S3Client; bucket: string } | null {
  if (cached !== undefined) return cached;
  const { R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_ENDPOINT } = process.env;
  if (!R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET || !R2_ENDPOINT) {
    cached = null;
    return null;
  }
  cached = {
    client: new S3Client({
      region: "auto",
      endpoint: R2_ENDPOINT,
      credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    }),
    bucket: R2_BUCKET,
  };
  return cached;
}

export function workerR2Configured(): boolean {
  return getWorkerR2() !== null;
}

export async function deleteR2Object(key: string): Promise<void> {
  const r2 = getWorkerR2();
  if (!r2) throw new Error("R2 not configured");
  await r2.client.send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }));
}

/** Every file whose address starts like this, and when it was written. */
export async function listR2Objects(prefix: string): Promise<{ key: string; at: Date }[]> {
  const r2 = getWorkerR2();
  if (!r2) throw new Error("R2 not configured");
  const files: { key: string; at: Date }[] = [];
  let next: string | undefined;
  do {
    const page = await r2.client.send(
      new ListObjectsV2Command({ Bucket: r2.bucket, Prefix: prefix, ContinuationToken: next }),
    );
    for (const file of page.Contents ?? []) files.push({ key: file.Key!, at: file.LastModified! });
    next = page.NextContinuationToken;
  } while (next);
  return files;
}

/**
 * The bucket for backups. It has its own key: one leaked key must not reach both the documents
 * and the backups.
 */
export function backupStore(): Store {
  const { BACKUP_R2_BUCKET: Bucket, BACKUP_R2_ACCESS_KEY_ID, BACKUP_R2_SECRET_ACCESS_KEY, R2_BUCKET } = process.env;
  const endpoint = process.env.BACKUP_R2_ENDPOINT ?? process.env.R2_ENDPOINT;
  if (!Bucket || !BACKUP_R2_ACCESS_KEY_ID || !BACKUP_R2_SECRET_ACCESS_KEY || !endpoint) {
    throw new Error("BACKUP_R2_BUCKET, BACKUP_R2_ACCESS_KEY_ID, BACKUP_R2_SECRET_ACCESS_KEY of het R2-adres ontbreekt");
  }
  if (Bucket === R2_BUCKET) throw new Error("BACKUP_R2_BUCKET is dezelfde bucket als die van de documenten");
  const client = new S3Client({
    region: "auto",
    endpoint,
    credentials: { accessKeyId: BACKUP_R2_ACCESS_KEY_ID, secretAccessKey: BACKUP_R2_SECRET_ACCESS_KEY },
  });
  return {
    async put(Key, Body) {
      await client.send(new PutObjectCommand({ Bucket, Key, Body }));
    },
    async get(Key) {
      const { Body } = await client.send(new GetObjectCommand({ Bucket, Key }));
      return Buffer.from(await Body!.transformToByteArray());
    },
    async list(Prefix) {
      const { Contents = [] } = await client.send(new ListObjectsV2Command({ Bucket, Prefix }));
      return Contents.map((o) => ({ name: o.Key!, at: o.LastModified! }));
    },
    async remove(Key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key }));
    },
  };
}
