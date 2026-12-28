/** Runs the weekly mail to the office and gives what it says. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";

import { mails, stubModule } from "../_support/preload";
import { textOf } from "./_hours";

stubModule("dotenv", { config: () => ({}) });

export async function weeklyMail(): Promise<string> {
  const load = createRequire(join(process.cwd(), "workers/_"));
  delete load.cache[load.resolve("./weekly-digest")];
  const { exit } = process;
  const done = new Promise<number | undefined>((resolve) => {
    process.exit = ((code?: number) => resolve(code)) as typeof process.exit;
  });
  try {
    load("./weekly-digest");
    assert.equal(await done, 0);
  } finally {
    process.exit = exit;
  }
  return textOf(mails.at(-1)!.html);
}
