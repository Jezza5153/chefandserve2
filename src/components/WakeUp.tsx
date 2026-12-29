"use client";

import { useEffect, useReducer } from "react";

/**
 * The React inside Next.js 15.5 can miss that the next page has arrived. Then a link seems to do
 * nothing, or a button stays on "Even geduld…" although everything was saved. Any small update makes
 * React look again, so this does one every second. It shows nothing.
 *
 * Only while the browser has nothing to do: a page that React is still drawing starts again at every
 * update, so a heavy one would never appear. Not every browser can say when that is. There it waits
 * longer than the five seconds after which React draws a page to the end in one go.
 *
 * It can go with Next.js 16: the React in there no longer misses it (react/react#37805).
 */
export function WakeUp() {
  const [, look] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (typeof window.requestIdleCallback !== "function") {
      const timer = setInterval(look, 6000);
      return () => clearInterval(timer);
    }
    let asked = 0;
    const timer = setInterval(() => {
      cancelIdleCallback(asked);
      asked = requestIdleCallback(() => look());
    }, 1000);
    return () => {
      clearInterval(timer);
      cancelIdleCallback(asked);
    };
  }, []);
  return null;
}
