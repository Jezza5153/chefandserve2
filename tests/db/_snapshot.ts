/** Run the nightly snapshot worker once, as the scheduler does. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { TestContext } from "node:test";

import { stubModule } from "../_support/preload";

// The worker reads a local settings file when it starts.
stubModule("dotenv", { config: () => ({}) });

export async function runSnapshot(t: TestContext, ...args: string[]): Promise<void> {
  const load = createRequire(join(process.cwd(), "workers/_"));
  delete load.cache[load.resolve("./metrics-snapshot")];
  const argv = process.argv;
  process.argv = [...argv.slice(0, 2), ...args];
  try {
    const code = await new Promise<number>((resolve) => {
      t.mock.method(process, "exit", ((c: number) => resolve(c)) as never);
      // `require`, because stand-ins do not reach modules loaded with `import()`.
      load("./metrics-snapshot");
    });
    assert.equal(code, 0);
  } finally {
    process.argv = argv;
    t.mock.restoreAll();
  }
}
