/**
 * Run as a program of its own by ai-prompt.test.ts: prints what every surface sends along, the way a
 * server that just started builds it. With "later": half a year on, in another time zone, and with
 * the rights of a planner in another order.
 */
const later = process.argv.includes("later");
if (later) {
  process.env.TZ = "Pacific/Auckland";
  const now = Date.now();
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...args: []) {
      super(...(args.length > 0 ? args : ([now + 200 * 86_400_000] as unknown as [])));
    }
    static now() {
      return now + 200 * 86_400_000;
    }
  } as unknown as DateConstructor;
}

async function main() {
  const { frozenFor, registryFor } = await import("@/lib/ai/runtime/system-prompt");
  const { ROLE_GRANTS } = await import("@/lib/rbac/catalog");
  const rights = [...ROLE_GRANTS.planner!];
  if (later) rights.reverse();
  const all = (["owner", "planner", "chef", "client"] as const).map((who) => frozenFor(who, registryFor(who, new Set(rights))));
  process.stdout.write(JSON.stringify(all));
}
void main();
