/**
 * What `scripts/import-old-shifts.ts` and `scripts/compare-old-system.ts` do with the words
 * typed behind them: read the files, print the outcome, return the exit code.
 *
 *   0  everything went well, or there is no difference
 *   1  rows were skipped, or there is a difference
 *   2  it could not start: a wrong word, a missing file or a missing column
 */
import { readFileSync, writeFileSync } from "node:fs";

import { compareWithOldSystem, sharedCounts, type Totals } from "@/lib/domain/old-system-compare";
import { dayKey, decodeFile, FileProblem } from "@/lib/domain/old-system-file";
import { importFromOldSystem, type ImportReport, type ImportRow } from "@/lib/domain/old-system-import";
import { undoImport } from "@/lib/domain/old-system-undo";

type Print = (line: string) => void;
class Usage extends Error {}

function options<Name extends string>(args: string[], names: readonly Name[]): Partial<Record<Name, string>> {
  const found: Partial<Record<Name, string>> = {};
  for (const arg of args) {
    const [, name, value] = /^--([a-z]+)(?:=(.+))?$/.exec(arg) ?? [];
    if (!names.includes(name as Name)) throw new Usage(`"${arg}" ken ik niet.`);
    if ((name === "execute") !== (value === undefined)) throw new Usage(`"${arg}" is niet volledig.`);
    found[name as Name] = value ?? "";
  }
  return found;
}
/** The shell does not fill in `~` when it stands behind an equals sign. */
const full = (path: string) => path.replace(/^~(?=\/)/, process.env.HOME ?? "~");
function file(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  try {
    return decodeFile(readFileSync(full(path)));
  } catch {
    throw new Usage(`Het bestand ${path} is niet te lezen.`);
  }
}
function day(name: string, text: string | undefined): string {
  const key = dayKey(text ?? "");
  if (!key) throw new Usage(`--${name}= moet een datum zijn, zoals 2027-01-31.`);
  return key;
}
/** A wrong start is explained; anything else is a fault in the program and keeps its trace. */
async function start(print: Print, usage: string, work: () => Promise<number>): Promise<number> {
  try {
    return await work();
  } catch (e) {
    if (!(e instanceof Usage || e instanceof FileProblem)) throw e;
    print(`Niet gestart. ${e.message}`);
    print(usage);
    return 2;
  }
}
function list(print: Print, title: string, lines: string[]) {
  if (!lines.length) return;
  print(`\n${title}`);
  for (const line of lines) print(`  - ${line}`);
}

const IMPORT_USAGE = `
Gebruik: import-old-shifts.ts --cutover=2027-02-01 [--shifts=diensten.csv] [--chefs=chefs.csv]
                              [--hours=uren.csv] [--execute]
         import-old-shifts.ts --undo=<naam van de import> [--execute]
Zonder --execute wordt er niets opgeslagen. Uitleg: docs/ops/moving-from-the-old-system.md`;

const OUTCOME: Record<ImportRow["outcome"], string> = {
  new: "nieuw",
  changed: "gewijzigd",
  same: "al goed",
  skipped: "OVERGESLAGEN",
};

export function importCommand(args: string[], print: Print = console.log): Promise<number> {
  return start(print, IMPORT_USAGE, async () => {
    const o = options(args, ["shifts", "chefs", "hours", "cutover", "undo", "execute"]);
    const execute = o.execute !== undefined;
    if (o.undo) {
      if (o.shifts || o.chefs || o.hours) throw new Usage("Terugdraaien gaat alleen, zonder bestanden.");
      return undo(o.undo, execute, print);
    }
    if (!o.shifts && !o.chefs && !o.hours) throw new Usage("Geef minstens een bestand op.");
    // Also for shifts: one from before that day would be paid by both systems.
    const cutover = day("cutover", o.cutover);
    const report = await importFromOldSystem({
      shifts: file(o.shifts), chefs: file(o.chefs), hours: file(o.hours), cutover, execute,
      started: (run) => print(`Import ${run} loopt. Dit kan een paar minuten duren.\n`),
    });
    printImport(report, print);
    return report.rows.some((r) => r.outcome === "skipped") ? 1 : 0;
  });
}

function printImport({ run, rows, byName, unknown, unusedColumns }: ImportReport, print: Print) {
  print(run ? `Opgeslagen als import ${run}` : "PROEF: er is niets opgeslagen. Dit zou er gebeuren:");
  for (const r of rows) {
    print(`${r.file} rij ${r.line}, dienst ${r.number}: ${OUTCOME[r.outcome]}${r.text && `. ${r.text}`}`);
  }
  list(print, "Kolommen waar niets mee gebeurt (typefout?):", unusedColumns);
  list(print, "Gevonden op naam. Kijk of dit klopt:", byName);
  list(print, "Voor een mens: niet gevonden of niet zeker", unknown);
  print("");
  for (const name of ["diensten", "chefs", "uren"] as const) {
    const mine = rows.filter((r) => r.file === name);
    if (!mine.length) continue;
    const counts = Object.entries(OUTCOME).map(([key, word]) => `${mine.filter((r) => r.outcome === key).length} ${word}`);
    print(`${name}: ${counts.join(", ")}`);
  }
  if (run) print(`Terugdraaien kan met --undo=${run}`);
}

async function undo(run: string, execute: boolean, print: Print): Promise<number> {
  const { removed, kept, changed } = await undoImport({ run, execute });
  const counts = Object.entries(removed).map(([name, n]) => `${n} × ${name}`);
  if (!counts.length && !kept.length && !changed.length) {
    print(`Er is hier niets van import ${run}.`);
    return 1;
  }
  print(`${execute ? "Weggehaald" : "PROEF: er is niets weggehaald. Dit zou weg gaan"}: ${counts.join(", ") || "niets"}`);
  list(print, "Dit blijft staan, kijk er zelf naar:", kept);
  list(print, "Dit bestond al en is door deze import veranderd. Zet het zelf terug:", changed);
  return kept.length || changed.length ? 1 : 0;
}

const COMPARE_USAGE = `
Gebruik: compare-old-system.ts --shifts=diensten.csv --chefs=chefs.csv [--hours=uren.csv]
                               --from=2027-01-04 [--to=2027-01-10] [--out=aantallen.csv]
Dit leest alleen. Uitleg: docs/ops/moving-from-the-old-system.md`;

export function compareCommand(args: string[], print: Print = console.log): Promise<number> {
  return start(print, COMPARE_USAGE, async () => {
    const o = options(args, ["shifts", "chefs", "hours", "from", "to", "out"]);
    if (!o.shifts || !o.chefs) throw new Usage("Geef --shifts= en --chefs= op.");
    const from = day("from", o.from);
    const to = o.to ? day("to", o.to) : from;
    if (to < from) throw new Usage("--to ligt voor --from.");
    const result = await compareWithOldSystem({ shifts: file(o.shifts)!, chefs: file(o.chefs)!, hours: file(o.hours), from, to });

    const line = (t: Totals) =>
      `${t.shifts} diensten, ${t.places} plekken, ${t.chefs} chefs, ${(t.minutes / 60).toFixed(2).replace(".", ",")} uur`;
    for (const d of result.days) {
      print(`${d.day}: ${d.differences.length ? "VERSCHIL" : "gelijk"}`);
      print(`  oud:  ${line(d.old)}`);
      print(`  hier: ${line(d.here)}`);
      for (const difference of d.differences) print(`  - ${difference}`);
    }
    list(print, "Niet te vergelijken:", result.unreadable);
    if (o.out) {
      writeFileSync(full(o.out), sharedCounts(result));
      print(`\nAlleen de aantallen, zonder namen: ${o.out}`);
    }
    print(result.equal ? "\nGeen verschil." : "\nEr is verschil. Wat hierboven staat bevat namen: deel dat niet.");
    return result.equal ? 0 : 1;
  });
}
