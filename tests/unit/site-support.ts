import { existsSync, readdirSync } from "node:fs";
import { dirname } from "node:path";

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
