/**
 * Smoke — a chef is taken off a shift (R2#13). Read-only + non-mutating.
 *
 * The columns exist that stop the arrival monitoring and hold the bell. Who hears what
 * stands in SHIFT_NEWS (src/lib/domain/shift-news.tsx); tests/db/shift-news.test.tsx walks
 * through all of it.
 *
 * Run (dev only): node --env-file=.env.local scripts/smoke-chef-replacement-handover.mjs
 * Plain JS so it runs under node directly (tsx is unreliable on Node 25 here).
 */
import "./lib/test-db.mjs";
import { neon } from "@neondatabase/serverless";

const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL ?? "";
if (!url) throw new Error("No DATABASE_URL — run via: node --env-file=.env.local scripts/...");
if (!/ep-green-mouse/.test(url)) {
  throw new Error(`Refusing: smoke runs against DEV (ep-green-mouse) only. Host looks like: ${(url.match(/@([^/]+)/) || [])[1]}`);
}
const sql = neon(url);
let failures = 0;
const ok = (label, pass) => {
  console.log(`${pass ? "✓" : "✗"} ${label}`);
  if (!pass) failures++;
};

const arr = await sql`
  SELECT column_name FROM information_schema.columns
  WHERE table_name='shift_arrival_checks' AND column_name IN ('shift_id','chef_id','status','stopped_at')`;
ok(`shift_arrival_checks stop columns present (${arr.length}/4)`, arr.length === 4);

const notif = await sql`
  SELECT column_name FROM information_schema.columns
  WHERE table_name='notifications' AND column_name IN ('type','entity_id','created_at')`;
ok(`notifications columns present (${notif.length}/3)`, notif.length === 3);

console.log(failures === 0 ? "\nSMOKE PASS" : `\nSMOKE FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
