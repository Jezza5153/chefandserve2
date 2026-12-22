/**
 * React's `cache()` remembers an answer for one page view, but only inside the Next server; in a
 * test it does nothing. This gives it that memory. Import it before the code under test and call
 * `newPageView()` for every page somebody opens.
 */
import * as React from "react";

import { stubModule } from "../_support/preload";

let answers = new Map<unknown, Map<string, unknown>>();
export const newPageView = () => void (answers = new Map());

const cache =
  <A extends unknown[], R>(fn: (...args: A) => R) =>
  (...args: A): R => {
    const mine = (answers.get(fn) ?? answers.set(fn, new Map()).get(fn)!) as Map<string, R>;
    const key = JSON.stringify(args);
    if (!mine.has(key)) mine.set(key, fn(...args));
    return mine.get(key)!;
  };
stubModule("react", { ...React, cache });
