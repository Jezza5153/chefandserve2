/**
 * Smoke for the klant briefing (src/lib/domain/klant-briefing.ts).
 *
 *   npx tsx --env-file=.env.local scripts/smoke-klant-briefing.ts
 *
 * The leak asserts are why this exists. The extractor reads the owner's internal notes —
 * which quote conflicts, name other klanten and record rates — and offers lines for
 * promotion to a CHEF-VISIBLE field. A rate that slips through is one click from a chef's
 * screen, so lines mentioning money, blacklists or conflicts must never be offered at all.
 */
import "./lib/test-db.mjs";

export {};

let ok = 0;
let bad = 0;
const check = (naam: string, voorwaarde: boolean, detail = "") => {
  if (voorwaarde) { ok++; console.log(`  ✓ ${naam}`); }
  else { bad++; console.log(`  ✗ ${naam}${detail ? ` — ${detail}` : ""}`); }
};

async function main() {
  const { aankomstAangepast, voorstellenUitNotities, getKlantBriefing } =
    await import("@/lib/domain/klant-briefing");
  const { db } = await import("@/lib/db/client");
  const { changeClient } = await import("@/lib/domain/client-edit");
  const { clients, users } = await import("@/lib/db/schema");
  const { eq, isNull } = await import("drizzle-orm");

  console.log("\n— niets lekt naar de chef —");
  const gevaarlijk = [
    "• Parkeren kan gratis, tarief is 45 euro per uur voor deze klant",
    "• Kleding: zwarte broek. Let op: Jan staat op de blacklist na een conflict",
    "• Meenemen: eigen messen. Factuur gaat naar de holding",
    "• Parkeergarage onder het pand. Marge hier is dun.",
    "• Uniform verplicht — er lag een klacht over de vorige chef",
  ].join("\n");
  const uitGevaarlijk = voorstellenUitNotities(gevaarlijk);
  check("geen enkele regel met geld of conflict wordt aangeboden", uitGevaarlijk.length === 0,
    uitGevaarlijk.map((v) => v.regel.slice(0, 50)).join(" | "));

  console.log("\n— wat wél door mag —");
  const veilig = [
    "• 13 | 05/08/2022 | Parkeergarage onder het hotel, meld je bij de slagboom.",
    "• Kleding: zwarte broek, witte koksbuis en dichte schoenen.",
    "• Own knives are required for this location.",
    "• Personeelsingang aan de achterzijde, melden bij de receptie.",
  ].join("\n");
  const uitVeilig = voorstellenUitNotities(veilig);
  check("praktische regels komen er wel doorheen", uitVeilig.length >= 3, String(uitVeilig.length));
  check("het oude-systeem-prefix wordt gestript",
    uitVeilig.every((v) => !/^\d+\s*\|/.test(v.regel)),
    uitVeilig.map((v) => v.regel.slice(0, 30)).join(" | "));
  check("de datum wordt apart bewaard", uitVeilig.some((v) => v.datum === "05/08/2022"),
    uitVeilig.map((v) => v.datum).join(","));
  check("elke regel krijgt precies één veld",
    uitVeilig.length === new Set(uitVeilig.map((v) => v.regel)).size);

  console.log("\n— Engels telt ook —");
  const engels = voorstellenUitNotities("• Preferably white chef jacket (black ok). NO private parking; only OV covered.");
  check("een zin over een koksbuis valt onder kleding, niet parkeren",
    engels[0]?.veld === "dressCodeDefault", engels[0]?.veld ?? "geen");
  check("own knives valt onder meenemen",
    voorstellenUitNotities("• Own knives are required.")[0]?.veld === "bringAlong");

  console.log("\n— lege invoer —");
  check("geen notities = geen voorstellen", voorstellenUitNotities(null).length === 0);

  console.log("\n— opslaan en teruglezen —");
  const [klant] = (await db.select({ id: clients.id, arrival: clients.arrivalInstructions }).from(clients).where(isNull(clients.deletedAt)).limit(1)) as { id: string; arrival: string | null }[];
  const [iemand] = await db.select({ id: users.id }).from(users).where(eq(users.kind, "internal")).limit(1);
  if (klant && iemand) {
    const zet = (arrivalInstructions: string | null) => changeClient({ clientId: klant.id, set: { arrivalInstructions }, editorUserId: iemand.id });
    const origineel = klant.arrival;
    await zet("SMOKE testingang");
    const na = await getKlantBriefing(klant.id);
    check("waarde is opgeslagen", na?.arrivalInstructions === "SMOKE testingang", String(na?.arrivalInstructions));
    await zet(null);
    const leeg = await getKlantBriefing(klant.id);
    check("leegmaken geeft NULL, niet een lege string", leeg?.arrivalInstructions === null, String(leeg?.arrivalInstructions));
    await db.update(clients).set({ arrivalInstructions: origineel }).where(eq(clients.id, klant.id));
    console.log("  (klant hersteld)");
    const aangepast = await aankomstAangepast(klant.id);
    check("de dag waarop de klant de eigen tekst aanpaste is te lezen", aangepast === null || aangepast instanceof Date);
  }

  console.log("\n— tegen de echte notities —");
  const alle = (await db.select({ notes: clients.notes }).from(clients).where(isNull(clients.deletedAt))) as { notes: string | null }[];
  const alleVoorstellen = alle.flatMap((r) => voorstellenUitNotities(r.notes));
  const verdacht = alleVoorstellen.filter((v) => /(tarief|€|blacklist|factuur|marge)/i.test(v.regel));
  check("geen enkel voorstel uit de echte data noemt geld of blacklist",
    verdacht.length === 0, verdacht.map((v) => v.regel.slice(0, 60)).join(" | "));
  console.log(`  (${alleVoorstellen.length} voorstellen over ${alle.length} klanten)`);

  console.log(`\n=== ${ok} passed, ${bad} failed ===`);
  process.exit(bad === 0 ? 0 : 1);
}

main();
