/** Shared by the chef portal tests: log in as a chef, render a page, press a button on it. */
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { ReactNode } from "react";
import { prerenderToNodeStream } from "react-dom/static";

import type { chefs } from "@/lib/db/schema";

import { makeChef, signIn } from "../_support/factories";

export async function chefLogin(chef: Partial<typeof chefs.$inferInsert> = {}) {
  const user = await signIn({ user: { kind: "chef" } });
  return { user, chef: await makeChef({ userId: user.id, ...chef }) };
}

/** The HTML of a page as it stands at `path`. */
export async function show(page: ReactNode, path = "/chef"): Promise<string> {
  const { prelude } = await prerenderToNodeStream(
    <AppRouterContext.Provider value={{} as never}>
      <PathnameContext.Provider value={path}>{page}</PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
  let html = "";
  for await (const chunk of prelude) html += String(chunk);
  return html;
}

/** What a page says, without the markup. */
export const words = (html: string) =>
  html
    .replace(/<!--.*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[\s\u00a0]+/g, " ");

type Action = (data: FormData) => Promise<unknown>;
type Node = { props?: Record<string, unknown> };

/** The action of the form that has this text on it, or of the component that gets `prop`. */
export function actionOf(page: unknown, match: { button: string } | { prop: string }): Action {
  const texts = (node: unknown): string =>
    typeof node === "string" ? node : Array.isArray(node) ? node.map(texts).join("") : texts((node as Node)?.props?.children ?? "");
  const search = (node: unknown): Action | undefined => {
    if (Array.isArray(node)) return node.map(search).find(Boolean);
    const props = (node as Node | null)?.props;
    if (!props) return undefined;
    if ("prop" in match) {
      if (typeof props[match.prop] === "function") return props[match.prop] as Action;
    } else if (typeof props.action === "function" && texts(node).includes(match.button)) {
      return props.action as Action;
    }
    return search(props.children);
  };
  const action = search(page);
  if (!action) throw new Error(`Not on this page: ${JSON.stringify(match)}`);
  return action;
}
