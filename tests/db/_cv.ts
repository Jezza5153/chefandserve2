/** File storage with a few CVs. Any other file is not there, and dicht.pdf is refused. Import this first. */
import { stubModule } from "../_support/preload";

/** A PDF of one page with this text on it. */
function pdf(text: string): Uint8Array {
  const page = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${page.length} >>\nstream\n${page}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let file = "%PDF-1.4\n";
  const at = objects.map((object, i) => {
    const start = file.length;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const xref = file.length;
  file += `xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  file += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(file);
}
const files: Record<string, string> = {
  "cv.pdf": "Sous-chef in een hotel, spreekt Frans, tien jaar ervaring",
  "oud.pdf": "Leerling in een lunchroom",
  /** A photo: a page without text. */
  "scan.pdf": "",
};
stubModule("@/lib/r2", {
  r2IsConfigured: () => true,
  getObjectBytes: async (key: string) => {
    const file = key.split("/").at(-1)!;
    const text = files[file];
    if (text === undefined) {
      throw Object.assign(new Error(`no file ${key}`), { name: file === "dicht.pdf" ? "AccessDenied" : "NoSuchKey" });
    }
    return pdf(text);
  },
});
