/** Two people at the same moment, for a test database with one connection. */
import assert from "node:assert/strict";

import type { TxConn } from "@/lib/db/tx";

import { transaction } from "../_support/preload";

/** Calls every function on `target` as before, and hands what comes out of it to `next`. */
function spy<T extends object>(target: T, next: (name: string, result: unknown) => unknown): T {
  return new Proxy(target, {
    get(from, name) {
      const value: unknown = Reflect.get(from, name);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => next(String(name), value.apply(from, args));
    },
  });
}

/**
 * Somebody else is done while the next transaction waits for its first lock on a row of `table`: after
 * the first look, before the second. `rival` writes with the handle of that same transaction.
 */
export async function whileWaitingFor<T>(table: string, rival: (tx: TxConn) => Promise<unknown>, action: () => Promise<T>): Promise<T> {
  const run = transaction.run;
  let came = false;
  const watch = (query: object, tx: TxConn): object =>
    spy(query, (name, result) => {
      if (name === "for" && !came && (result as { toSQL(): { sql: string } }).toSQL().sql.includes(` from "${table}"`)) {
        came = true;
        return rival(tx).then(() => result);
      }
      return name !== "then" && result && typeof result === "object" ? watch(result, tx) : result;
    });
  transaction.run = (fn) => {
    transaction.run = run;
    return run((tx) => fn(spy(tx as object, (name, result) => (name === "select" ? watch(result as object, tx as TxConn) : result))));
  };
  try {
    const done = await action();
    assert.ok(came, `nobody waited for ${table}`);
    return done;
  } finally {
    transaction.run = run;
  }
}
