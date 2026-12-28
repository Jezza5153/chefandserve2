/** How our PDFs look: the colours, and what every document has. */
import { StyleSheet } from "@react-pdf/renderer";

export const BURGUNDY = "#801B2B";
export const INK = "#29292A";
export const MUTED = "#6B6B6E";
export const LIGHT = "#E7D7DB";
export const BG = "#FAF7F5";

export const pdfStyle = StyleSheet.create({
  page: { padding: 36, paddingBottom: 56, fontSize: 10, color: INK, fontFamily: "Helvetica" },
  brand: { fontSize: 9, letterSpacing: 2, color: BURGUNDY, textTransform: "uppercase" },
  title: { fontSize: 22, marginTop: 4, fontFamily: "Helvetica-Bold" },
  section: { marginTop: 20 },
  h2: { fontSize: 12, fontFamily: "Helvetica-Bold", marginBottom: 8 },
  thead: { flexDirection: "row", borderBottom: `1 solid ${LIGHT}`, paddingBottom: 4, marginBottom: 2 },
  th: { fontSize: 8, color: MUTED, textTransform: "uppercase", letterSpacing: 1 },
  tr: { flexDirection: "row", paddingVertical: 3, borderBottom: `0.5 solid ${BG}` },
  td: { fontSize: 9 },
  footer: { position: "absolute", bottom: 24, left: 36, right: 36, fontSize: 8, color: MUTED, borderTop: `1 solid ${LIGHT}`, paddingTop: 6, flexDirection: "row", justifyContent: "space-between" },
});
