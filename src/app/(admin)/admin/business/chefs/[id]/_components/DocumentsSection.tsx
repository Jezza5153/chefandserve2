import { chefs } from "@/lib/db/schema";
import type { ChefDocumentListItem } from "@/lib/domain/chef-documents";
import { DOCUMENT_LABELS, isIdentityPaper, needsCheck } from "@/lib/domain/chef-papers";
import { formatDutchDay } from "@/lib/dutch-time";

import { DocumentReview, DocumentState } from "./DocumentReview";
import { DocumentUploader } from "./DocumentUploader";

type ChefRow = typeof chefs.$inferSelect;

/**
 * Documenten. The actions stay in page.tsx (they close over the route `id` / session) and arrive as
 * props. A paper about who somebody is goes by its kind here: the name of the file can say too much.
 */
export function DocumentsSection({
  chef,
  documents,
  deleteDocument,
  uploadRequest,
  r2Ready,
  ...judge
}: {
  chef: ChefRow;
  documents: ChefDocumentListItem[];
  deleteDocument: (formData: FormData) => Promise<void>;
  uploadRequest: Parameters<typeof DocumentUploader>[0]["requestUpload"];
  r2Ready: boolean;
} & Omit<Parameters<typeof DocumentReview>[0], "doc">) {
  return (
    <section className="mt-8 rounded-lg border border-ink-200 bg-white p-6">
      {/* @verbatim-start */}
      <div className="mb-4">
        <h2 className="font-serif text-lg text-ink-900">Documenten</h2>
        <p className="mt-1 text-sm text-ink-700">
          CV, foto, certificaten, ID-bewijs. Bestanden worden veilig opgeslagen
          in Cloudflare R2 — alleen toegankelijk via tijdelijk-getekende links.
        </p>
      </div>

      {documents.length > 0 ? (
        <ul className="mb-4 space-y-2">
          {documents.map((doc) => (
            <li
              key={doc.id}
              className="rounded border border-ink-200 bg-bg-gray px-3 py-2"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink-900">
                    {isIdentityPaper(doc.type) ? DOCUMENT_LABELS[doc.type] : doc.filename}
                  </p>
                  <p className="text-xs text-ink-500">
                    {isIdentityPaper(doc.type) ? null : `${DOCUMENT_LABELS[doc.type]} · `}
                    {doc.sizeBytes ? `${(doc.sizeBytes / 1024 / 1024).toFixed(1)} MB · ` : null}
                    {formatDutchDay(doc.createdAt, {})}
                  </p>
                  {needsCheck(doc.type) ? <DocumentState doc={doc} /> : null}
                </div>
                <div className="flex items-center gap-2">
                  {doc.downloadUrl && (
                    <a
                      href={doc.downloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="rounded-full border border-ink-200 bg-white px-3 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-ink-900 hover:border-burgundy hover:text-burgundy"
                    >
                      Bekijk
                    </a>
                  )}
                  <form action={deleteDocument}>
                    <input type="hidden" name="documentId" value={doc.id} />
                    <button
                      type="submit"
                      className="rounded-full border border-red-200 bg-white px-3 py-1 font-ui text-[10px] font-medium uppercase tracking-[0.15em] text-red-700 hover:bg-red-50"
                    >
                      Verwijder
                    </button>
                  </form>
                </div>
              </div>
              {needsCheck(doc.type) ? <DocumentReview doc={doc} {...judge} /> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-4 text-sm text-ink-500">Nog geen documenten geupload.</p>
      )}

      <DocumentUploader
        chefId={chef.id}
        requestUpload={uploadRequest}
        disabled={!r2Ready}
      />
      {/* @verbatim-end */}
    </section>
  );
}
