/** Which files the portals and the office take. Pure: the same rule for the field in the browser and the server. */
import { getDict, type Dict } from "@/lib/i18n/get-dict";
import { fill } from "@/lib/i18n/locales";

const TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

export const MAX_FILE_MB = 10;

/** Why this file is refused, in the language of `t`, or null when it is fine. */
export function uploadProblem(
  file: { mimeType: string; sizeBytes: number },
  t: Dict = getDict("nl"),
): string | null {
  if (!TYPES.has(file.mimeType)) return t.upload.wrongType;
  const mb = file.sizeBytes / 1024 / 1024;
  // Rounded up: a file just over the limit must not read as "10.0 of at most 10".
  if (mb > MAX_FILE_MB) return fill(t.upload.tooBig, { size: Math.ceil(mb), mb: MAX_FILE_MB });
  return null;
}
