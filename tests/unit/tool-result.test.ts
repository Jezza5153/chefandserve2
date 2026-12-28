/** How much of an answer goes along to the model, and what it reads about the rest. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { fitForModel, forModel } from "@/lib/ai/runtime/tool-result";
import type { AnyTool, ToolRunResult } from "@/lib/ai/types";

/** A row of exactly `size` characters. */
const row = (id: number, size: number) => ({ id, text: "x".repeat(size - JSON.stringify({ id, text: "" }).length) });
const rows = (count: number, size: number) => Array.from({ length: count }, (_, i) => row(100 + i, size));
const heard = (result: ToolRunResult, name = "hours.list_awaiting_approval") => forModel({ name } as AnyTool, { status: "ok", ...result });

test("what fits goes along as it is, and nothing gives no data", () => {
  const data = { a: 1, rows: [1, 2] };
  assert.equal(fitForModel(data).json, JSON.stringify(data));
  for (const nothing of [null, undefined, {}, []]) assert.equal(fitForModel(nothing).json, "");
});

test("no row stays behind that would fit", () => {
  const { json, lists } = fitForModel({ count: 18, rows: rows(18, 344) });
  assert.deepEqual(lists, [{ field: "rows", shown: 17, of: 18 }]);
  assert.ok(json.length <= 6000);
  const read = JSON.parse(json) as { count: number; rows: { id: number }[] };
  assert.equal(read.count, 18);
  assert.deepEqual(read.rows.map((r) => r.id), rows(17, 344).map((r) => r.id));
});

test("a bare list is cut the same way", () => {
  const { json, lists } = fitForModel(rows(40, 50), 200);
  assert.deepEqual(lists, [{ field: "", shown: 3, of: 40 }]);
  assert.ok(json.length <= 200);
  assert.equal((JSON.parse(json) as unknown[]).length, 3);
});

test("with several lists the longest gives way, and every list stays", () => {
  const day = { open48h: rows(3, 200), topMatches: rows(3, 1100), toConfirm: rows(4, 330), awaitingChef: rows(4, 330), requests: rows(1, 400) };
  const { json, lists } = fitForModel(day);
  assert.ok(json.length <= 6000);
  assert.deepEqual(Object.keys(JSON.parse(json) as object), Object.keys(day));
  const shown = Object.fromEntries(lists.map((l) => [l.field, l.shown]));
  assert.deepEqual(shown, { open48h: 3, topMatches: 2, toConfirm: 4, awaitingChef: 4, requests: 1 });
  assert.match(heard({ data: day, summary: "Vandaag" }, "planner.cockpit"), /\n\nLijst topMatches: 2 van 3\. Vraag gerichter voor de rest\.$/);
});

test("one thing that is too long is cut, and says so", () => {
  for (const data of [{ blob: "x".repeat(5000) }, [{ blob: "x".repeat(5000) }, { id: 1 }], "x".repeat(5000)]) {
    const { json, lists } = fitForModel(data, 200);
    assert.match(json, /ONVOLLEDIG/);
    assert.ok(json.length <= 260);
    assert.deepEqual(lists, []);
  }
});

test("the model reads which part of the list it has", () => {
  const words = (shown: number, list: Omit<NonNullable<ToolRunResult["lists"]>[number], "field">, size = 20) =>
    heard({ data: { rows: rows(shown, size) }, summary: "Uren", lists: [{ field: "rows", ...list }] }).split("\n\n").at(-1);
  assert.equal(words(8, { total: 8, skipped: 0 }), "Lijst: compleet, 8 regels.");
  assert.equal(words(1, { total: 1 }), "Lijst: compleet, 1 regel.");
  assert.equal(words(40, { total: 40, skipped: 0 }, 344), "Lijst: regel 1 tot en met 17 van 40. De rest: dezelfde vraag met skip 17.");
  assert.equal(words(23, { total: 40, skipped: 17 }, 344), "Lijst: regel 18 tot en met 34 van 40. De rest: dezelfde vraag met skip 34.");
  assert.equal(words(6, { total: 40, skipped: 34 }), "Lijst: regel 35 tot en met 40 van 40.");
  assert.equal(words(0, { total: 40, skipped: 50 }), "Lijst: er zijn 40 regels, na regel 40 komt niets meer.");
  assert.equal(words(10, { total: 23 }), "Lijst: 10 van 23. Vraag gerichter voor de rest.");
  assert.equal(words(10, { total: "meer" }), "Lijst: 10 regels, en er zijn er meer. Vraag gerichter voor de rest.");
});

test("with more than one list each has its name", () => {
  const lists = [{ field: "chefs", total: 30 }, { field: "clients", total: 2 }, { field: "nothing", total: 0 }];
  const text = heard({ data: { chefs: rows(15, 20), clients: rows(2, 20), nothing: [] }, summary: "32", lists });
  assert.equal(text.split("\n\n").at(-1), "Lijst chefs: 15 van 30. Vraag gerichter voor de rest.\nLijst clients: compleet, 2 regels.");
});

test("the line about the list stands outside the text by others", () => {
  const text = heard({ data: { requests: rows(2, 40) }, summary: "Twee", lists: [{ field: "requests", total: 2, skipped: 0 }] }, "chefs.list_profile_changes");
  assert.deepEqual(text.split("\n\n").map((line) => line.startsWith("untrusted_text: ")), [true, true, false]);
});
