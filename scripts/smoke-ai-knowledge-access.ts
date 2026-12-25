/**
 * Execution smoke: can the assistant actually REACH the notes in this database? (dev DB, throwaway
 * rows, cleaned up on failure too)
 *
 *   npx tsx --env-file=.env.local scripts/smoke-ai-knowledge-access.ts
 *
 * The routing eval never executes a tool, so only running it proves the path works — and it also
 * proves the AVG contract (PII redacted before the text leaves the tool). Which words find what, and
 * who may find it, is in tests/db/note-search.test.ts and tests/db/ai-knowledge-rights.test.ts.
 */
import "./lib/test-db.mjs";

export {}; // module-marker: zonder top-level import ziet tsc dit als globaal script

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (url.includes("ep-icy-scene")) {
    console.error("REFUSING: smoke creates throwaway rows — dev only.");
    process.exit(2);
  }

  const { db } = await import("@/lib/db/client");
  const { chefs, clients } = await import("@/lib/db/schema");
  const { searchNotes } = await import("@/lib/domain/note-search");
  const { chefsDossier, clientsDossier } = await import("@/lib/ai/tools/dossier");
  const { eq } = await import("drizzle-orm");

  let pass = 0;
  let fail = 0;
  const ok = (name: string, cond: boolean, extra?: unknown) => {
    if (cond) { pass++; console.log(`  ✓ ${name}`); }
    else { fail++; console.error(`  ✗ ${name}`, extra ?? ""); }
  };

  const tag = `Zwaanshoekfictief${Date.now()}`;
  const chefNotes = [
    "═══ Oud systeem (ShiftManager, overgezet 2026-07-27) ═══",
    "Historie oud systeem: 155 uitnodigingen · ±1149 uur gewerkt",
    `• 2025-10-22 (Helena): Werkte veel bij ${tag}. Bereikbaar op 0612345678 of test.smoke@example.com. Tarief €32,50.`,
  ].join("\n");

  const [chef] = await db
    .insert(chefs)
    .values({ fullName: `SMOKE Kennis Chef ${Date.now()}`, status: "active", notes: chefNotes })
    .returning({ id: chefs.id, name: chefs.fullName });
  let klant: { id: string; name: string };
  try {
    [klant] = await db
      .insert(clients)
      .values({
        companyName: `SMOKE Kennis Klant ${Date.now()}`,
        status: "active",
        notes: `Blacklist (oud): Jan Jansen — kwam niet opdagen. Briefing: eigen messen mee. Contact 0687654321.`,
      })
      .returning({ id: clients.id, name: clients.companyName });
  } catch (e) {
    await db.delete(chefs).where(eq(chefs.id, chef.id)); // geen weesrij achterlaten
    throw e;
  }

  const find = async (queries: string[], rights = ["chefs.read", "clients.read", "shifts.read"]) =>
    (await searchNotes({ queries, limit: 10 }, new Set(rights))).hits;
  try {
    // 1. the search finds the chef by something only the NOTES contain
    const hits = await find([tag]);
    const hit = hits.find((h) => h.chefId === chef.id);
    ok("zoeken vindt de chef op een woord uit de notitie", !!hit, hits.length);
    ok("met de dag van de notitie zelf", hit?.datum === "2025-10-22", hit?.datum);
    ok("deels kloppende vraag levert alsnog de notitie", (await find([`${tag} zeppelinfabriek`])).some((h) => h.chefId === chef.id));
    const zilch = await find(["zeppelinfabriek", "vliegdekschip"]);
    ok("volledig niet-kloppende vraag levert niets", zilch.length === 0, zilch.length);

    // 1b. permission scope: without clients.read no klant-notitie may come back
    const chefOnly = await find(["blacklist"], ["chefs.read", "shifts.read"]);
    ok("zonder clients.read géén klant-notities", chefOnly.every((h) => !h.clientId), chefOnly.length);

    // 2. the text is redacted — no phone/e-mail may reach the model
    ok("tekst bevat géén telefoonnummer", !/0612345678/.test(hit?.tekst ?? ""), hit?.tekst);
    ok("tekst bevat géén e-mailadres", !/test\.smoke@example\.com/.test(hit?.tekst ?? ""), hit?.tekst);

    // 3. dossier tool returns the notes directly (no index involved)
    const ctx = { actor: { requestedByUserId: "smoke", effectivePerms: new Set(["chefs.read", "chefs.write", "clients.read"]) } } as never;
    const d = (await chefsDossier.run({ chefId: chef.id }, ctx)) as { data: { notes: string }; summary: string };
    ok("chefs.dossier geeft de notitie terug", d.data.notes.includes("Historie oud systeem"), d.data.notes.slice(0, 80));
    ok("chefs.dossier redigeert telefoonnummer", !/0612345678/.test(d.data.notes));
    ok("chefs.dossier behoudt het tarief (geen over-redactie)", /32,50/.test(d.data.notes));

    const k = (await clientsDossier.run({ clientId: klant.id }, ctx)) as { data: { notes: string } };
    ok("clients.dossier geeft blacklist-reden terug", /kwam niet opdagen/.test(k.data.notes), k.data.notes.slice(0, 80));

    // 4. an unknown id must fail loudly, not silently return nothing
    let threw = false;
    try {
      await chefsDossier.run({ chefId: "00000000-0000-0000-0000-000000000000" }, ctx);
    } catch { threw = true; }
    ok("onbekende chefId → duidelijke fout", threw);
  } finally {
    await db.delete(chefs).where(eq(chefs.id, chef.id));
    await db.delete(clients).where(eq(clients.id, klant.id));
  }

  console.log(`\n${fail === 0 ? "✓ ALL PASS" : "✗ FAILURES"} — ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
