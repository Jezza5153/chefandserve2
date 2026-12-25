"use client";

import { useRef, useState } from "react";

import { useT } from "@/lib/i18n/LocaleProvider";
import { fill } from "@/lib/i18n/locales";
import { MAX_FILE_MB, uploadProblem } from "@/lib/upload-problem";

const DEFAULT_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif";

export type RequestUpload = (args: {
  filename: string;
  mimeType: string;
  sizeBytes: number;
}) => Promise<{ ok: true; uploadUrl: string; documentId: string } | { ok: false; error: string }>;

type Status =
  | { kind: "idle" }
  | { kind: "uploading"; progress: number }
  | { kind: "done"; filename: string }
  | { kind: "error"; message: string };

/**
 * One file, straight from the browser to the file storage: requestUpload() gives the address, the
 * file goes there, onUploaded(id) says that it arrived.
 *
 * The form around it cannot be sent while a file is on its way: the field then holds the reason as
 * its validity message. It stays switched on, because a browser does not check a field that is off.
 *
 * `onCleared` makes the file optional: called when another file is chosen and when the person goes on
 * without one. Only with it does a failed file hold up the form, because then there is a way out.
 */
export function FileUploader({
  requestUpload,
  accept = DEFAULT_ACCEPT,
  currentFilename,
  onUploaded,
  onCleared,
  disabled,
}: {
  requestUpload: RequestUpload;
  accept?: string;
  currentFilename?: string | null;
  onUploaded?: (documentId: string, filename: string) => void;
  onCleared?: () => void;
  disabled?: boolean;
}) {
  const t = useT();
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const field = useRef<HTMLInputElement>(null);
  const running = useRef<AbortController | null>(null);

  function show(next: Status) {
    const holdUp = next.kind === "uploading" ? t.upload.wait : next.kind === "error" && onCleared ? next.message : "";
    field.current?.setCustomValidity(holdUp);
    // Else choosing the same file again changes nothing, and the browser says nothing.
    if (next.kind === "error" && field.current) field.current.value = "";
    setStatus(next);
  }

  function clear() {
    running.current?.abort();
    if (field.current) field.current.value = "";
    onCleared?.();
    show({ kind: "idle" });
  }

  async function handlePick(file: File | null) {
    if (!file) return clear();
    running.current?.abort();
    onCleared?.();
    const mine = new AbortController();
    running.current = mine;
    const showMine = (next: Status) => {
      if (!mine.signal.aborted) show(next);
    };

    const mimeType = file.type || "application/octet-stream";
    const problem = uploadProblem({ mimeType, sizeBytes: file.size }, t);
    if (problem) return show({ kind: "error", message: problem });

    show({ kind: "uploading", progress: 0 });
    try {
      const result = await requestUpload({ filename: file.name, mimeType, sizeBytes: file.size });
      if (mine.signal.aborted) return;
      if (!result.ok) return show({ kind: "error", message: result.error });
      await put(result.uploadUrl, file, mimeType, mine.signal, (progress) =>
        showMine({ kind: "uploading", progress }),
      );
      if (mine.signal.aborted) return;
      show({ kind: "done", filename: file.name });
      onUploaded?.(result.documentId, file.name);
    } catch {
      showMine({ kind: "error", message: onCleared ? t.upload.failedOptional : t.upload.failed });
    }
  }

  if (disabled) {
    return (
      <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        {t.upload.unavailable}
      </p>
    );
  }

  const existing = status.kind === "done" ? status.filename : status.kind === "idle" ? currentFilename : null;
  const canClear = onCleared && status.kind !== "idle";

  return (
    <div>
      <input
        ref={field}
        type="file"
        accept={accept}
        aria-label={t.upload.label}
        onChange={(e) => handlePick(e.target.files?.[0] ?? null)}
        className="block min-h-11 w-full text-sm text-ink-700 file:mr-3 file:min-h-11 file:rounded-full file:border-0 file:bg-burgundy file:px-4 file:py-2 file:font-ui file:text-[11px] file:font-medium file:uppercase file:tracking-[0.12em] file:text-white hover:file:bg-burgundy-900"
      />
      {status.kind === "uploading" && (
        <div role="status" className="mt-2">
          <p className="text-sm text-ink-700">{fill(t.upload.busy, { progress: status.progress })}</p>
          <div className="mt-1 h-1 overflow-hidden rounded-full bg-ink-200">
            <div className="h-full bg-burgundy transition-all" style={{ width: `${status.progress}%` }} />
          </div>
        </div>
      )}
      {status.kind === "error" && (
        <p role="alert" className="mt-1 text-sm text-red-700">
          {status.message}
        </p>
      )}
      {existing && <p className="mt-1 break-words text-sm text-emerald-700">✓ {existing}</p>}
      {canClear && (
        <button type="button" onClick={clear} className="min-h-11 text-sm text-burgundy underline underline-offset-4">
          {status.kind === "done" ? t.upload.remove : t.upload.without}
        </button>
      )}
      <p className="mt-1 text-xs text-ink-500">
        {fill(accept === "application/pdf" ? t.upload.hintPdf : t.upload.hint, { mb: MAX_FILE_MB })}
      </p>
    </div>
  );
}

function put(
  url: string,
  file: File,
  mimeType: string,
  signal: AbortSignal,
  onProgress: (percent: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(String(xhr.status))));
    xhr.onerror = xhr.onabort = () => reject(new Error("no answer"));
    signal.addEventListener("abort", () => xhr.abort());
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", mimeType);
    xhr.send(file);
  });
}
