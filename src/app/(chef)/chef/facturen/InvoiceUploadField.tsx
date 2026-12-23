"use client";

import { useState } from "react";

import { FileUploader, type RequestUpload } from "@/components/forms/FileUploader";
import { useT } from "@/lib/i18n/LocaleProvider";

/**
 * CHEF-PR7: optional invoice-PDF upload for a ZZP self-bill. Sits inside the
 * invoice <form>; once the file has arrived, a hidden input sends its r2Key with the invoice.
 */
export function InvoiceUploadField({ requestUpload }: { requestUpload: RequestUpload }) {
  const [r2Key, setR2Key] = useState("");
  const t = useT();
  return (
    <div>
      <span className="text-sm text-ink-800">{t.invoices.uploadLabel}</span>
      <div className="mt-1">
        <FileUploader
          requestUpload={requestUpload}
          onUploaded={setR2Key}
          onCleared={() => setR2Key("")}
          accept="application/pdf"
        />
      </div>
      <input type="hidden" name="invoiceR2Key" value={r2Key} />
    </div>
  );
}
