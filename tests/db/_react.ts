/** What a component shows after something happened in the browser, in a test without one. Import this first. */
import * as React from "react";

import { stubModule } from "../_support/preload";

export const browser: {
  /** The form that is open: what every empty state (`useState(null)`) then holds. */
  open: string | null;
  /** The cookies the page can read. Null while the server renders. */
  cookies: string | null;
} = { open: null, cookies: null };

stubModule("react", {
  ...React,
  useState: (start: unknown) => React.useState(start === null && browser.open !== null ? browser.open : start),
  useSyncExternalStore: (_subscribe: unknown, inBrowser: () => unknown, onServer: () => unknown) => {
    if (browser.cookies === null) return onServer();
    Object.assign(globalThis, { document: { cookie: browser.cookies } });
    try {
      return inBrowser();
    } finally {
      delete (globalThis as { document?: unknown }).document;
    }
  },
});
