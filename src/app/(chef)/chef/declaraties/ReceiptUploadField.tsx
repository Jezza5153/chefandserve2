"use client";

import { useState } from "react";

import { FileUploader, type RequestUpload } from "@/components/forms/FileUploader";
import { useT } from "@/lib/i18n/LocaleProvider";

/**
 * CHEF-PR9b: optional receipt photo for an expense claim. Sits INSIDE the expense
 * <form>; once the file has arrived, a hidden input sends its r2Key with the claim.
 */
export function ReceiptUploadField({ requestUpload }: { requestUpload: RequestUpload }) {
  const [r2Key, setR2Key] = useState("");
  const t = useT();

  return (
    <div>
      <span className="text-sm text-ink-800">{t.expenses.receiptLabel}</span>
      <div className="mt-1">
        <FileUploader requestUpload={requestUpload} onUploaded={setR2Key} onCleared={() => setR2Key("")} />
      </div>
      <input type="hidden" name="receiptR2Key" value={r2Key} />
    </div>
  );
}
