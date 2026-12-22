/** The words a client reads for every mix of chefs on one shift. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { clientShiftStatus } from "@/lib/client-shift-labels";

type P = { status: string; hoursStatus?: string };
const p = (status: string, hoursStatus?: string): P => ({ status, hoursStatus });
const read = (placements: P[], shift = "open") => clientShiftStatus(shift, placements).label;

const table: [mix: P[], words: string][] = [
  [[], "Wacht op planning"],
  [[p("draft")], "Wacht op planning"],
  [[p("proposed")], "Chef voorgesteld"],
  [[p("accepted"), p("proposed")], "Chef heeft toegezegd"],
  [[p("confirmed"), p("accepted"), p("proposed")], "Shift bevestigd"],
  [[p("confirmed"), p("rejected"), p("cancelled"), p("no_show"), p("draft")], "Shift bevestigd"],
  [[p("completed"), p("confirmed")], "Shift afgerond"],
  [[p("rejected")], "Chef niet beschikbaar"],
  [[p("cancelled"), p("rejected")], "Chef valt uit"],
  [[p("no_show"), p("cancelled")], "Chef niet verschenen"],
  [[p("completed", "submitted"), p("rejected")], "Uren wachten op jouw akkoord"],
  [[p("completed", "exported"), p("completed", "submitted")], "Uren wachten op jouw akkoord"],
  [[p("completed", "client_signed"), p("completed")], "Shift afgerond"],
  [[p("completed", "exported"), p("completed", "admin_approved")], "Goedgekeurd voor uitbetaling"],
  [[p("confirmed"), p("cancelled", "draft")], "Shift bevestigd"],
  [[p("completed", "void")], "Uren vervallen"],
  [[p("completed", "void"), p("completed", "submitted")], "Uren wachten op jouw akkoord"],
  [[p("completed", "void"), p("completed", "exported")], "Afgerond"],
  [[p("cancelled", "draft")], "Chef valt uit"],
  [[p("no_show", "void")], "Chef niet verschenen"],
  [[p("cancelled", "submitted")], "Uren wachten op jouw akkoord"],
];

for (const [mix, words] of table) {
  const name = mix.map((x) => (x.hoursStatus ? `${x.status} (${x.hoursStatus})` : x.status)).join(" + ");
  test(`${name || "nobody"}: ${words}`, () => {
    assert.equal(read(mix).humanStatus, words);
    assert.equal(read([...mix].reverse()).humanStatus, words);
  });
}

test("chefs who dropped out and concepts never change what a live chef gives", () => {
  const gone = ["cancelled", "rejected", "no_show", "draft"];
  for (const live of ["proposed", "accepted", "confirmed", "completed"]) {
    for (let mask = 0; mask < 2 ** gone.length; mask++) {
      const others = gone.filter((_, i) => mask & (1 << i)).map((s) => p(s, "exported"));
      const { best, label } = clientShiftStatus("filled", [...others, p(live)]);
      assert.equal(best?.status, live);
      assert.deepEqual(label, read([p(live)]));
    }
  }
});

test("a cancelled shift is cancelled, whatever its chefs and hours say", () => {
  for (const [mix] of table) assert.equal(read(mix, "cancelled").humanStatus, "Geannuleerd");
});
