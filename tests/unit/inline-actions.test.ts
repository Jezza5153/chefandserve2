/**
 * What an action in a page uses of the page around it, Next sends along to the browser while it draws
 * that page. Two things then stop the page, and neither the types nor the build say so.
 */
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";

import ts from "typescript";

type Named = Map<string, ts.Node | undefined>;

const isAction = (n: ts.Node): n is ts.FunctionLikeDeclaration & { body: ts.Block } =>
  ts.isFunctionLike(n) && "body" in n && !!n.body && ts.isBlock(n.body as ts.Block) &&
  (n.body as ts.Block).statements.some((s) => ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression) && s.expression.text === "use server");

function namesOf(name: ts.BindingName): string[] {
  return ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((e) => (ts.isBindingElement(e) ? namesOf(e.name) : []));
}

/** What is declared in this function itself, not in one inside it. */
function declaredIn(scope: ts.Node): Named {
  const found: Named = new Map();
  const look = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n) && n !== scope && n.name) found.set(n.name.text, n);
    if (ts.isFunctionLike(n) && n !== scope) return;
    if (ts.isVariableDeclaration(n)) for (const name of namesOf(n.name)) found.set(name, n.initializer);
    if (ts.isParameter(n)) for (const name of namesOf(n.name)) found.set(name, undefined);
    ts.forEachChild(n, look);
  };
  look(scope);
  return found;
}

function troubleIn(file: string, code: string): string[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const trouble: string[] = [];
  const visit = (n: ts.Node, around: Named[]): void => {
    if (isAction(n)) {
      const own = declaredIn(n);
      const uses = new Map<string, Set<string>>();
      const look = (m: ts.Node): void => {
        const { parent } = m;
        const isKey = (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === m;
        if (ts.isIdentifier(m) && !isKey && !own.has(m.text) && around.some((s) => s.has(m.text))) {
          const how = ts.isPropertyAccessExpression(parent) ? (parent.questionDotToken ? "?." : ".") : "whole";
          uses.set(m.text, (uses.get(m.text) ?? new Set()).add(how));
        }
        ts.forEachChild(m, look);
      };
      look(n.body);
      for (const [name, how] of uses) {
        const value = around.find((s) => s.has(name))!.get(name);
        if (value && ts.isFunctionLike(value) && !isAction(value)) trouble.push(`${file}: ${name} is a function`);
        if (how.has("?.") && how.has(".") && !how.has("whole")) trouble.push(`${file}: ${name} can be empty`);
      }
    }
    const inside = ts.isFunctionLike(n) && !isAction(n) ? [declaredIn(n), ...around] : around;
    ts.forEachChild(n, (c) => visit(c, inside));
  };
  visit(source, []);
  return trouble;
}

test("an action in a page uses nothing of that page that cannot travel or that may not be there", () => {
  const files = globSync("src/**/*.tsx");
  assert.ok(files.length > 100);
  assert.deepEqual(files.flatMap((f) => troubleIn(f, readFileSync(f, "utf8"))), []);
});

test("this finds a function of the page, and a value that is read before the check that it is there", () => {
  const page = (line: string) => `
    function Page({ usual }) {
      const say = (x) => x;
      const id = 1;
      async function other() { "use server"; }
      async function save() { "use server"; ${line} }
    }`;
  assert.deepEqual(troubleIn("a.tsx", page("return say(id);")), ["a.tsx: say is a function"]);
  assert.deepEqual(troubleIn("a.tsx", page("if (usual?.street && id === usual.street) return;")), ["a.tsx: usual can be empty"]);
  for (const fine of ["await other();", "return usual?.street;", "if (usual && usual.street) return;", "const say = 1; return say;"]) {
    assert.deepEqual(troubleIn("a.tsx", page(fine)), [], fine);
  }
});
