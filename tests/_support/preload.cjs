/**
 * What `npm test` loads first: `./preload.ts`, in the main thread only.
 *
 * tsx keeps a helper thread, and Node runs `--require` in there too, before TypeScript works in it.
 * Node 22 stops on that. Plain JavaScript, so it can be read before tsx is ready.
 */
const { isMainThread } = require("node:worker_threads");

if (isMainThread) require("./preload.ts");
