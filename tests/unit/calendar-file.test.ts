/** The calendar file that a phone or Outlook reads. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { buildIcs } from "@/lib/calendar/ics";

const event = {
  uid: "placement-1@chefandserve.nl",
  summary: "Sous chef",
  startsAt: new Date("2026-10-12T15:00:00Z"),
  endsAt: new Date("2026-10-12T21:00:00Z"),
  status: "CONFIRMED" as const,
};
/** The lines as the calendar reads them: each at most 75 bytes, and folded lines whole again. */
function read(args: { calendarName?: string } & Partial<Parameters<typeof buildIcs>[0]["events"][number]>) {
  const { calendarName = "Chef & Serve", ...more } = args;
  const file = buildIcs({ calendarName, events: [{ ...event, ...more }] });
  for (const line of file.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75, line);
  assert.ok(!file.includes("\uFFFD"));
  return file.replaceAll("\r\n ", "").split("\r\n");
}

test("a new line of any kind stays inside its own line of the file", () => {
  for (const end of ["\n", "\r\n", "\r"]) {
    const lines = read({ location: `Dorpsstraat 1${end}STATUS:CANCELLED` });
    assert.ok(lines.includes("LOCATION:Dorpsstraat 1\\nSTATUS:CANCELLED"));
    assert.ok(!lines.includes("STATUS:CANCELLED"));
  }
});

test("a long line is cut by the size of the file, not in the middle of a letter", () => {
  const summary = `${"é".repeat(60)}${"👩‍🍳".repeat(20)}${"a".repeat(100)}`;
  assert.ok(read({ summary }).includes(`SUMMARY:${summary}`));
});

test("a long name of a calendar comes through whole", () => {
  const calendarName = `Chef & Serve — ${"Café Zeezicht aan de Boulevard ".repeat(5).trim()}`;
  assert.ok(read({ calendarName }).includes(`X-WR-CALNAME:${calendarName}`));
});
