/**
 * ops.history — the assistant's window on the operational archive of the OLD system.
 *
 * Without this, every "hoe druk is juli normaal", "welke klant boekte het meest" or "is
 * dit een normale week" gets answered from a system that has run zero shifts: the honest
 * answer is 0, and the useful answer sits in four years of archive. This tool serves the
 * archive explicitly labelled as such, so the model can say "in het oude systeem" instead
 * of blending two systems into one wrong number.
 *
 * Read-only, owner surface (shifts.read). Aggregates only — no chef or shift PII.
 */
import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import {
  getLegacyClientDemand,
  getLegacyMonths,
  getLegacySameMonth,
  getLegacySummary,
  type LegacyClientStatus,
} from "@/lib/domain/legacy-ops";
import { partOf } from "@/lib/domain/part-of-list";
import { amsterdamDayKey, formatDutchDay } from "@/lib/dutch-time";

/** "2026-07" or "2026-07-01" → "juli 2026" */
export const maandNl = (month: string) => formatDutchDay(`${month.slice(0, 7)}-01`, { month: "long", year: "numeric" });

/** The archive is a copy and stops on the day it was made, so no answer goes without that day. */
export const kopieVan = (day: string | null) =>
  day ? `kopie van ${formatDutchDay(day, { day: "numeric", month: "long", year: "numeric" })}` : "kopie zonder datum";

const NA_DE_KOPIE = "Wat er na die dag gebeurde, staat er niet in.";

const STATUS_NL: Record<LegacyClientStatus, string> = {
  in_dit_systeem: "staat hier als klant",
  nog_niet_overgezet: "boekte nog toen de kopie werd gemaakt, heeft hier geen account",
  opgevolgd: "ging verder onder een nieuwe naam",
  weggevallen: "boekte al maanden niet toen de kopie werd gemaakt",
};

export const opsHistory = defineTool({
  name: "ops.history",
  title: "Historie uit het oude systeem",
  description:
    "Cijfers uit het OUDE systeem, vanaf 2022: diensten en gewerkte uren per maand, bezetting, en welke klanten hoeveel boekten. Het is een KOPIE die stopt op de dag dat hij gemaakt is: noem die datum altijd. Voor vroeger en voor wat normaal is: 'hoe druk is juli normaal', 'hoeveel diensten deden we vorig jaar'. Bij 'welke klanten zijn we kwijt' laat per_klant alleen zien wie toen al maanden niet boekte, niet wie er weg is: het oude systeem liep daarna door. Tel deze cijfers NOOIT op bij die van dit systeem, noem ze apart. Niet voor de cijfers van dit systeem (business.overview, reports.platform_kpi). Read-only.",
  risk: "read",
  permission: { resource: "shifts", action: "read" },
  input: z.object({
    view: z
      .enum(["samenvatting", "per_maand", "zelfde_maand", "per_klant"])
      .optional()
      .describe("samenvatting (standaard) · per_maand (laatste maanden) · zelfde_maand (deze maand in eerdere jaren) · per_klant (wie boekte het meest)"),
    maand: z.number().int().min(1).max(12).optional().describe("Voor view=zelfde_maand: 1-12. Standaard de huidige maand."),
    limit: z.number().int().min(1).max(36).optional().describe("Bij per_maand: hoeveel maanden, standaard 12. Bij per_klant: hoeveel klanten, standaard 15"),
  }),
  run: async (input) => {
    const view = input.view ?? "samenvatting";
    const summary = await getLegacySummary();
    if (!summary) {
      return {
        data: { available: false },
        summary: "Er staat nog geen historie uit het oude systeem in het archief.",
      };
    }
    const kopie = kopieVan(summary.bijgewerkt);
    const bron = `oude systeem, ${kopie}`;

    if (view === "per_maand") {
      const limit = input.limit ?? 12;
      const { rows: maanden, total } = partOf(await getLegacyMonths(limit + 1), limit);
      const vol = maanden.find((m) => m.afgerond);
      const half = maanden.filter((m) => !m.afgerond);
      return {
        data: { bron, maanden },
        lists: [{ field: "maanden", total }],
        summary:
          `Oude systeem (${kopie}), laatste ${maanden.length} maanden. ` +
          (vol
            ? `Laatste volledige maand is ${maandNl(vol.month)}: ${vol.diensten} diensten, ${vol.urenGewerkt} uur, bezetting ${vol.bezettingPct ?? "-"}%.`
            : "Er zit geen volledige maand bij.") +
          (half.length
            ? ` ${half.map((m) => maandNl(m.month)).join(" en ")}: ${half[0]!.opmerking}. Vergelijk dat niet met een volle maand.`
            : ""),
      };
    }

    if (view === "zelfde_maand") {
      const m = input.maand ?? Number(amsterdamDayKey(new Date()).slice(5, 7));
      const maand = formatDutchDay(`2000-${String(m).padStart(2, "0")}-01`, { month: "long" });
      const jaren = await getLegacySameMonth(m);
      const vol = jaren.filter((r) => r.afgerond);
      const half = jaren.filter((r) => !r.afgerond);
      const gem = vol.length ? Math.round(vol.reduce((a, r) => a + r.diensten, 0) / vol.length) : 0;
      return {
        data: { bron, maand, jaren },
        summary:
          (vol.length
            ? `${maand} in het oude systeem (${kopie}): gemiddeld ${gem} diensten per jaar over ${vol.length} volledige ${vol.length === 1 ? "maand" : "maanden"} (${vol.map((r) => `${r.month.slice(0, 4)}: ${r.diensten}`).join(", ")}).`
            : `Geen volledige ${maand} in het oude systeem (${kopie}).`) +
          (half.length ? ` ${half.map((r) => r.month.slice(0, 4)).join(" en ")} telt niet mee, ${half[0]!.opmerking}.` : ""),
      };
    }

    if (view === "per_klant") {
      const { klanten, totalen, teMigreren } = await getLegacyClientDemand(input.limit ?? 15);
      const shape = ({ status, ...k }: (typeof klanten)[number]) => ({ ...k, status: STATUS_NL[status] });
      return {
        data: {
          bron,
          klanten: klanten.map(shape),
          aantallen: Object.fromEntries(Object.entries(totalen).map(([status, n]) => [STATUS_NL[status as LegacyClientStatus], n])),
          nogOverzetten: teMigreren.map(shape),
        },
        lists: [
          { field: "klanten", total: Object.values(totalen).reduce((a, n) => a + n, 0) },
          { field: "nogOverzetten", total: teMigreren.length },
        ],
        summary:
          `Oude systeem (${kopie}), top ${klanten.length} klanten: ${klanten.slice(0, 3).map((r) => `${r.klant} (${r.diensten})`).join(", ")}.` +
          ` Alle klanten daar: ${totalen.in_dit_systeem} hier als klant, ${totalen.opgevolgd} verder onder een nieuwe naam, ${totalen.nog_niet_overgezet} boekte toen nog en heeft hier geen account, ${totalen.weggevallen} boekte toen al maanden niet.` +
          (teMigreren.length
            ? ` Om over te zetten: ${teMigreren.slice(0, 5).map((r) => `${r.klant} (${r.diensten})`).join(", ")}.`
            : "") +
          ` ${NA_DE_KOPIE} Zeg dus van geen klant dat die weg is.`,
      };
    }

    return {
      data: { bron, ...summary },
      summary:
        summary.van && summary.tot
          ? `Oude systeem (${kopie}), ${maandNl(summary.van)} t/m ${maandNl(summary.tot)}, alleen volledige maanden: ${summary.diensten.toLocaleString("nl-NL")} diensten, ${summary.uren.toLocaleString("nl-NL")} gewerkte uren, gemiddelde bezetting ${summary.bezettingPct ?? "-"}%. ${NA_DE_KOPIE} Dit staat LOS van de cijfers van dit systeem.`
          : `Er zit nog geen volledige maand in het oude systeem (${kopie}).`,
    };
  },
});
