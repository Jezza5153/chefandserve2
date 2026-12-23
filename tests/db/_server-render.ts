/**
 * Renders the way the Next server does, with React's own `cache()`: an answer is remembered for one
 * render and gone after it. Import this before the code under test.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { join } from "node:path";

import * as React from "react";

import { stubModule } from "../_support/preload";

// Next does this too. Without it React cannot tell which render an answer belongs to.
Object.assign(globalThis, { AsyncLocalStorage });
const modules = join(process.cwd(), "node_modules");
/* eslint-disable @typescript-eslint/no-require-imports */
const server = require(join(modules, "react/react.react-server.js")) as typeof React;
stubModule("react", { ...React, ...server });
const { renderToReadableStream } = require(
  join(modules, "next/dist/compiled/react-server-dom-webpack/server.edge.js"),
) as { renderToReadableStream: (tree: unknown, clientModules: object, options: object) => ReadableStream };
/* eslint-enable @typescript-eslint/no-require-imports */

/** One page view: all these parts of the page run side by side in one render. */
export async function pageView(...parts: (() => Promise<unknown>)[]): Promise<void> {
  const errors: unknown[] = [];
  const tree = parts.map((part, key) => {
    const Part = async () => {
      await part();
      return null;
    };
    return server.createElement(Part, { key });
  });
  const stream = renderToReadableStream(tree, {}, { onError: (e: unknown) => void errors.push(e) });
  await new Response(stream).text();
  if (errors.length) throw errors[0];
}
