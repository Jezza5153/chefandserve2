"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Select } from "@/components/forms/Fields";
import { FileUploader, type RequestUpload } from "@/components/forms/FileUploader";
import { useT } from "@/lib/i18n/LocaleProvider";

import { fileArrived } from "./actions";
import { UPLOAD_KINDS } from "./upload-kinds";

/** The shared upload field with the kind of document in front of it; the list refreshes when a file has arrived. */
export function ChefDocUploader({
  requestUpload,
}: {
  requestUpload: (type: string, ...args: Parameters<RequestUpload>) => ReturnType<RequestUpload>;
}) {
  const router = useRouter();
  const t = useT().documenten;
  /** The page asks for itself which files are there, so it also works when this does not. */
  const arrived = () => void fileArrived().catch(() => undefined).then(() => router.refresh());
  const [type, setType] = useState<string>(UPLOAD_KINDS[0]);

  return (
    <div className="space-y-3">
      <label className="block">
        <span className="text-sm text-ink-800">{t.kind}</span>
        <Select value={type} onChange={(e) => setType(e.target.value)} className="mt-1">
          {UPLOAD_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {kind === "id_document" ? t.passport : t.types[kind]}
            </option>
          ))}
        </Select>
      </label>
      <FileUploader requestUpload={(file) => requestUpload(type, file)} onUploaded={arrived} />
    </div>
  );
}
