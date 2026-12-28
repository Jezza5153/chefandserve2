/**
 * Smoke — chef shift-relative reminders (CHEF-PR4). Pure logic, no DB.
 * Mirrors src/app/api/cron/shift-reminders/route.ts: only the MOST-URGENT tier counts, each tier
 * once, and a tier whose moment has passed is skipped (`until`).
 * Run: node scripts/smoke-chef-shift-reminders.mjs
 */
let f = 0; const ok = (l, p) => { console.log(`${p?"✓":"✗"} ${l}`); if(!p) f++; };

const TIERS = [{key:"24h",hours:24,until:18},{key:"2h",hours:2,until:1},{key:"start",hours:0.25,until:0}];
function dueTier(hoursUntil) {
  const tier = TIERS.findLast((x) => hoursUntil <= x.hours);
  return tier && hoursUntil >= tier.until ? tier.key : null;
}
// "send" = due tier exists AND not already sent
function send(hoursUntil, sent) { const t = dueTier(hoursUntil); return t && !sent.has(t) ? t : null; }

ok("25h out → no tier due", dueTier(25) === null);
ok("24h out → 24h tier", dueTier(24) === "24h");
ok("18h out → still 24h tier", dueTier(18) === "24h");
ok("5h out → too late for 24h, too early for 2h", dueTier(5) === null);
ok("2h out → 2h tier", dueTier(2) === "2h");
ok("1h out → 2h tier", dueTier(1) === "2h");
ok("45min out → too late for 2h, too early for start", dueTier(0.75) === null);
ok("15min out → start tier", dueTier(0.25) === "start");
ok("5min out → start tier", dueTier(5/60) === "start");

// normal lifecycle: each tier fires once
const sent = new Set();
let t;
t = send(24, sent); ok("fires 24h first", t === "24h"); sent.add(t);
t = send(20, sent); ok("24h already sent → silent at 20h", t === null);
t = send(2, sent); ok("fires 2h", t === "2h"); sent.add(t);
t = send(0.25, sent); ok("fires start", t === "start"); sent.add(t);
t = send(0.1, sent); ok("start already sent → silent", t === null);

// late confirm at 1h before → 2h tier fires, NEVER the stale 24h
const late = new Set();
t = send(1, late); ok("late-confirm @1h → 2h (not 24h)", t === "2h"); late.add(t);
ok("late-confirm never sends 24h", !late.has("24h"));

console.log(f === 0 ? "\nSMOKE PASS" : `\nSMOKE FAIL (${f})`);
process.exit(f === 0 ? 0 : 1);
