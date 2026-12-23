/** File storage in memory. Import this first. `store.down` makes it fail. */
import { stubModule } from "../_support/preload";

export const store = { files: new Map<string, Uint8Array>(), down: false };

const work = <T>(done: () => T) =>
  store.down ? Promise.reject(new Error("storage is down")) : Promise.resolve(done());

// eslint-disable-next-line @typescript-eslint/no-require-imports
const real = require("@/lib/r2") as typeof import("@/lib/r2");
stubModule("@/lib/r2", {
  ...real,
  r2IsConfigured: () => true,
  putObject: (key: string, body: Uint8Array) => work(() => void store.files.set(key, new Uint8Array(body))),
  getObjectBytes: (key: string) =>
    work(() => {
      const file = store.files.get(key);
      if (!file) throw new Error("no such file");
      return file;
    }),
});
