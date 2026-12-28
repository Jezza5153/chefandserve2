import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { dirname } from "node:path";

import loadCustomRoutes from "next/dist/lib/load-custom-routes";
import { modifyRouteRegex } from "next/dist/lib/redirect-status";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { prepareDestination } from "next/dist/shared/lib/router/utils/prepare-destination";

import nextConfig from "../../next.config";

/** The public pages, read from the folders: everything outside a (portal) group. */
export function publicPagePaths(): string[] {
  const folders = readdirSync("src/app", { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("("))
    .filter((entry) => existsSync(`src/app/${entry.name}/page.tsx`));
  return ["/", ...folders.map((entry) => `/${entry.name}`)];
}

/** Every address the app answers, portals and API included. A changing part becomes "1". */
export function appPaths(): string[] {
  const files = readdirSync("src/app", { recursive: true, encoding: "utf8" });
  return files
    .filter((file) => /(^|\/)(page|route)\.tsx?$/.test(file))
    .map((file) => {
      const parts = dirname(file).split("/").filter((part) => part !== "." && !part.startsWith("("));
      return `/${parts.map((part) => (part.startsWith("[") ? "1" : part)).join("/")}`;
    });
}

/** Every file in the public folder, by its address. */
export function publicFilePaths(): string[] {
  return readdirSync("public", { recursive: true, encoding: "utf8", withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => `${entry.parentPath.replace(/^public/, "")}/${entry.name}`);
}

/** The rules as Next runs them, with the ones it adds by itself. */
export const routes = loadCustomRoutes(nextConfig as never);

/** Follows an address through the redirects, the way the server does. */
export async function visit(address: string): Promise<{ path: string; steps: number[] }> {
  const { redirects } = await routes;
  const steps: number[] = [];
  let path = address;
  next: for (;;) {
    assert.ok(steps.length < 5, `${address} never arrives`);
    for (const rule of redirects) {
      const internal = (rule as { internal?: boolean }).internal;
      const params = getPathMatch(rule.source, {
        strict: true,
        removeUnnamedParams: true,
        regexModifier: internal ? undefined : (regex) => modifyRouteRegex(regex, ["/_next"]),
      })(path);
      if (!params) continue;
      const { newUrl } = prepareDestination({
        appendParamsToQuery: false,
        destination: rule.destination,
        params,
        query: {},
      });
      assert.ok(newUrl.startsWith("/"), `${path} is sent to "${newUrl}", which is no address`);
      steps.push("permanent" in rule && rule.permanent ? 308 : 307);
      path = newUrl;
      continue next;
    }
    return { path, steps };
  }
}
