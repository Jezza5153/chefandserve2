/** Migration 0089: the lists of the assistant move to their own tables, and the rules of those tables. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { aiFacts, chefs, clients, dossierNotes, officeReminders, users, type NewAiFact } from "@/lib/db/schema";

import { useDatabase } from "../_support/db";
import { makeChef, makeClient, makeUser } from "../_support/factories";

useDatabase();

const TAG = "0089_round6";
const file = readFileSync(`drizzle/${TAG}.sql`, "utf8");
const statementsOf = (sql: string) => sql.split("--> statement-breakpoint");
const steps = statementsOf(file);
const move = steps.slice(-4);
const checks = [...file.matchAll(/^--   (SELECT[\s\S]*?;)$/gm)].map((m) => m[1]!.replace(/^--/gm, ""));

/* ----- a database from before, with lists in it ----- */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const day = "2026-11-03T09:15:00.000Z";
const LONG = `Bel ${"altijd eerst de receptie en ".repeat(20)}dan pas de keuken`;

const memory = (n: number, userId: string, text: unknown, more: object = {}) => ({ id: id(n), userId, text, createdAt: day, ...more });
const ANNA = [
  memory(1, "anna", "Ik wil korte antwoorden."),
  memory(2, "anna", "  ÉÉN  overzicht\tper\u00a0week!? "),
  memory(3, "anna", "ik wil KORTE antwoorden"), // the same sentence again, from before the list looked for that
  memory(4, "anna", LONG),
  memory(5, "bob", "Van een ander"),
  memory(6, "anna", "   "),
  { id: "f-7", text: "Zonder eigenaar en zonder datum" },
  memory(8, "anna", "Datum die niet bestaat", { createdAt: "2026-02-31T10:00:00Z" }),
  memory(1, "anna", "Een id dat er al is", { createdAt: "gisteren" }),
  "los woord",
  null,
];
const SHARED = [memory(20, "anna", "Uit de tijd voor de eigen lijst"), memory(21, "bob", "Bob werkt niet op vrijdag"), memory(22, "weg", "Van iemand zonder account")];

const reminder = (n: number, dueAt: unknown, more: object = {}) => ({
  id: id(n), userId: "anna", body: `Taak ${n}`, dueAt, done: false, createdAt: day, completedAt: null, ...more,
});
const REMINDERS = [
  reminder(31, null),
  reminder(32, "2026-12-24"),
  reminder(33, "2026-07-01"),
  reminder(34, "2026-12-24T14:30"),
  reminder(35, "2026-07-01T14:30:00"),
  reminder(36, "2026-12-24T14:30:00Z"),
  reminder(37, "2026-12-24T14:30:00.000+01:00"),
  reminder(38, "maandag"),
  reminder(39, "2026-02-30"),
  reminder(40, "infinity"),
  reminder(41, "2026-12-24T25:10"),
  reminder(42, "2026-12-20", { done: true, completedAt: "2026-12-21T08:00:00.000Z" }),
  reminder(43, "", { done: true, userId: "bob" }),
  reminder(44, null, { userId: "weg" }),
  { id: "r-45", userId: "bob", body: "Met een eigen nummer" },
  { ...reminder(46, 20261224), body: null },
  7,
];

let old: PGlite;
before(async () => {
  old = await PGlite.create();
  const { entries } = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: { tag: string }[] };
  for (const { tag } of entries.slice(0, entries.findIndex((e) => e.tag === TAG))) {
    for (const statement of statementsOf(readFileSync(`drizzle/${tag}.sql`, "utf8"))) if (statement.trim()) await old.exec(statement);
  }
  await old.exec(`
    insert into users (id, email, name, kind) values
      ('anna', 'anna@test.invalid', 'Office', 'internal'), ('bob', 'bob@test.invalid', 'Office', 'internal'), ('cas', 'cas@test.invalid', 'Office', 'internal');
    insert into clients (id, company_name) values ('cl', 'Hotel');
    insert into chefs (id, full_name) values ('ch', 'Chef');
    insert into shifts (id, client_id, starts_at, ends_at, role_needed) values ('s', 'cl', '2026-10-12 08:00Z', '2026-10-12 16:00Z', 'sous_chef');
    insert into placements (id, shift_id, chef_id, status) values ('p', 's', 'ch', 'completed');
    insert into shift_hours (placement_id, shift_id, chef_id, client_id, started_at, ended_at, worked_minutes, chef_rate_cents, client_rate_cents)
      values ('p', 's', 'ch', 'cl', '2026-10-12 08:00Z', '2026-10-12 16:00Z', 480, 2800, 4500);
    insert into agenda_events (type, starts_at, title) values ('follow_up', '2026-12-24 10:00Z', 'Bellen');
    insert into ai_actions (user_id, assistant_seq, position, tool_use_id, tool, risk, status) values ('anna', 1, 0, 'x', 'memory.remember', 'self', 'done');
    insert into ai_memory_proposals (id, user_id, fact, fact_norm, status, decided_at) values
      ('${id(51)}', 'anna', 'Klant wil een vaste chef.', 'klant wil een vaste chef', 'pending', null),
      ('${id(52)}', 'anna', 'Ik wil korte antwoorden', 'ik wil korte antwoorden', 'pending', null),
      ('${id(53)}', 'anna', 'Al ja gezegd', 'al ja gezegd', 'accepted', now()),
      ('${id(54)}', 'bob', 'Al nee gezegd', 'al nee gezegd', 'dismissed', now());
  `);
  await lists(old, { "owner_memory:anna": { items: ANNA }, owner_memory: { items: SHARED }, owner_reminders: { items: REMINDERS } });
});
after(() => old.close());

/** Set lists of the assistant, as the old code stored them. */
async function lists(on: PGlite, values: Record<string, unknown>) {
  for (const [key, value] of Object.entries(values)) {
    await on.query(
      "insert into business_settings (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value",
      [key, JSON.stringify(value)],
    );
  }
}
/** Work on a copy of the old database. */
async function onCopy(work: (copy: PGlite) => Promise<void>) {
  const copy = (await old.clone()) as PGlite;
  try {
    await work(copy);
  } finally {
    await copy.close();
  }
}
const run = async (on: PGlite, list: string[]) => {
  for (const step of list) await on.exec(step);
};
const find = async (on: PGlite, query: string) => (await on.query<Record<string, unknown>>(query)).rows;
const everything = async (on: PGlite) => ({
  facts: await find(on, "select * from ai_facts order by personal_to, statement_norm, id"),
  reminders: await find(on, "select * from office_reminders order by id"),
  log: await find(on, "select id, action, after from audit_log order by created_at, id"),
});
/** The same, without what is made up at the moment itself. */
const inShort = async (on: PGlite) => {
  const { facts, reminders, log } = await everything(on);
  return {
    facts: facts.map((f) => [f.personal_to, f.kind, f.status, f.source, f.statement]),
    reminders: reminders.map((r) => [r.id, r.body, r.due_at && (r.due_at as Date).toISOString(), r.whole_day, r.done_at !== null]),
    moved: log.map((l) => [l.action, l.after]),
  };
};
const statusOf = async (on: PGlite, norm: string) =>
  (await find(on, `select status from ai_facts where statement_norm = '${norm}' order by created_at, status`)).map((f) => f.status);
const doneOf = async (on: PGlite, n: number) => (await find(on, `select done_at from office_reminders where id = '${id(n)}'`))[0]!.done_at as Date | null;

/* ----- the move ----- */

test("what somebody asked to remember counts as a preference of that person, each sentence once", async () => {
  await onCopy(async (copy) => {
    await run(copy, steps);
    const { facts } = await everything(copy);
    const mine = facts.filter((f) => f.source === "old_memory");
    assert.deepEqual(
      mine.map((f) => [f.personal_to, f.statement, f.statement_norm]),
      [
        ["anna", LONG, LONG.toLowerCase()],
        ["anna", "Datum die niet bestaat", "datum die niet bestaat"],
        ["anna", "Een id dat er al is", "een id dat er al is"],
        ["anna", "Ik wil korte antwoorden.", "ik wil korte antwoorden"],
        ["anna", "Zonder eigenaar en zonder datum", "zonder eigenaar en zonder datum"],
        ["anna", "ÉÉN  overzicht\tper\u00a0week!?", "één overzicht per week"],
        ["bob", "Bob werkt niet op vrijdag", "bob werkt niet op vrijdag"],
      ],
    );
    for (const f of mine) {
      assert.deepEqual([f.kind, f.status, f.said_by, f.decided_by], ["preference", "active", f.personal_to, f.personal_to]);
      assert.ok(f.decided_at && f.chef_id === null && f.client_id === null && f.effect === null);
    }
    const first = mine.find((f) => f.id === id(1))!;
    assert.equal(first.statement, "Ik wil korte antwoorden.");
    assert.equal((first.decided_at as Date).toISOString(), day);
  });
});

test("a proposal that waits is asked on, and not when the person said it himself or answered it", async () => {
  await onCopy(async (copy) => {
    await run(copy, steps);
    const asked = await find(copy, "select id, kind, status, statement, personal_to, decided_at from ai_facts where source = 'mining'");
    assert.deepEqual(asked, [
      { id: id(51), kind: "preference", status: "proposed", statement: "Klant wil een vaste chef.", personal_to: "anna", decided_at: null },
    ]);
  });
});

test("a reminder keeps its day in every shape it was stored, and its text when the day cannot be read", async () => {
  await onCopy(async (copy) => {
    await run(copy, steps);
    const { reminders } = await everything(copy);
    const by = new Map(reminders.map((r) => [r.id, r]));
    const seen = (n: number) => {
      const r = by.get(id(n))!;
      return [r.body, r.due_at && (r.due_at as Date).toISOString(), r.whole_day];
    };
    assert.deepEqual(
      [31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 46].map(seen),
      [
        ["Taak 31", null, false],
        ["Taak 32", "2026-12-23T23:00:00.000Z", true], // the start of the day here, in winter and in summer
        ["Taak 33", "2026-06-30T22:00:00.000Z", true],
        ["Taak 34", "2026-12-24T13:30:00.000Z", false],
        ["Taak 35", "2026-07-01T12:30:00.000Z", false],
        ["Taak 36", "2026-12-24T14:30:00.000Z", false],
        ["Taak 37", "2026-12-24T13:30:00.000Z", false],
        ["Taak 38 (maandag)", null, false],
        ["Taak 39 (2026-02-30)", null, false],
        ["Taak 40 (infinity)", null, false],
        ["Taak 41 (2026-12-24T25:10)", null, false],
        ["(20261224)", null, false],
      ],
    );
    assert.equal(reminders.filter((r) => r.done_at === null).length, 13);
    assert.equal((await doneOf(copy, 42))!.toISOString(), "2026-12-21T08:00:00.000Z");
    assert.equal((await doneOf(copy, 43))!.toISOString(), day); // ticked off, nobody knows when
    assert.deepEqual(reminders.filter((r) => r.user_id === "bob").map((r) => r.body).sort(), ["Met een eigen nummer", "Taak 43"]);
    assert.ok(reminders.every((r) => r.reminded_at === null));
  });
});

test("the old lists and all other rows stay as they are, and the new columns start empty", async () => {
  await onCopy(async (copy) => {
    const tables = ["business_settings", "ai_memory_proposals", "placements", "shift_hours", "agenda_events", "ai_actions", "users"];
    const all = async () => Promise.all(tables.map((table) => find(copy, `select * from ${table} order by 1`)));
    const was = await all();
    await run(copy, steps);
    const added = new Set<string>();
    (await all()).forEach((rows, i) => {
      assert.equal(rows.length, was[i]!.length);
      rows.forEach((row, n) => {
        for (const [column, value] of Object.entries(row)) {
          if (column in was[i]![n]!) assert.deepEqual(value, was[i]![n]![column], `${tables[i]}.${column}`);
          else {
            added.add(`${tables[i]}.${column}`);
            assert.equal(value, null);
          }
        }
      });
    });
    assert.deepEqual([...added].sort(), [
      "agenda_events.reminded_at", "ai_actions.undo", "ai_actions.undo_until", "ai_actions.undone_at", "placements.before_draft", "shift_hours.unsigned_reason",
    ]);
  });
});

test("a second run changes nothing, of everything or of the move alone", async () => {
  await onCopy(async (copy) => {
    await run(copy, steps);
    const once = await everything(copy);
    await run(copy, steps);
    await run(copy, move);
    assert.deepEqual(await everything(copy), once);
  });
});

test("a line of any length comes over whole and once, also when two begin the same", async () => {
  // No two parts the same, so the database cannot make it shorter.
  const start = `Bel ${randomBytes(2000).toString("hex")}`;
  const [one, two] = [`${start} eerst de receptie.`, `${start} eerst de keuken`];
  await onCopy(async (copy) => {
    await lists(copy, { "owner_memory:cas": { items: [memory(70, "cas", one), memory(71, "cas", two), memory(72, "cas", one.toUpperCase())] } });
    await run(copy, steps);
    await run(copy, move);
    const mine = await find(copy, "select statement from ai_facts where personal_to = 'cas' order by id");
    assert.deepEqual(mine.map((f) => f.statement), [one, two]);
  });
});

test("the same sentence of two people stands once for each of them", async () => {
  await onCopy(async (copy) => {
    await lists(copy, { owner_memory: { items: [memory(73, "bob", "Geen mail op zondag"), memory(74, "cas", "geen mail op zondag.")] } });
    await run(copy, steps);
    await run(copy, move);
    const same = await find(copy, "select personal_to, status from ai_facts where statement_norm = 'geen mail op zondag' order by 1");
    assert.deepEqual(same, [{ personal_to: "bob", status: "active" }, { personal_to: "cas", status: "active" }]);
  });
});

test("nothing comes back of somebody who was erased", async () => {
  await onCopy(async (copy) => {
    await copy.exec("update users set email = 'deleted-bob@erased.invalid' where id = 'bob'");
    await run(copy, steps);
    await run(copy, move);
    const { facts, reminders } = await everything(copy);
    assert.deepEqual([facts.filter((f) => f.personal_to === "bob"), reminders.filter((r) => r.user_id === "bob")], [[], []]);
    assert.ok(facts.length > 0 && reminders.length > 0);
    const left = await find(copy, checks[3]!);
    assert.deepEqual(left.filter((r) => r.person === "bob").map((r) => r.key).sort(), ["owner_memory", "owner_reminders"]);
  });
});

test("stopped after any step and started again gives the same as in one go", async () => {
  let inOneGo: unknown;
  await onCopy(async (copy) => {
    await run(copy, steps);
    inOneGo = await inShort(copy);
  });
  for (let stop = 1; stop < steps.length; stop++) {
    await onCopy(async (copy) => {
      await run(copy, steps.slice(0, stop));
      await run(copy, steps);
      assert.deepEqual(await inShort(copy), inOneGo, `stopped after ${stop} steps`);
    });
  }
});

test("run again after the release: what changed in the old lists comes along", async () => {
  await onCopy(async (copy) => {
    await run(copy, steps);
    const later = new Date(Date.now() + 60_000).toISOString();
    await lists(copy, {
      // The first sentence is gone, one is new, and the proposal got a yes.
      "owner_memory:anna": {
        items: [...ANNA.slice(1, 2), ...ANNA.slice(3), memory(60, "anna", "Nieuw sinds de eerste keer"), memory(61, "anna", "Klant wil een vaste chef")],
      },
      // Bob took his only sentence away: he now has a list of his own, and it is empty.
      "owner_memory:bob": { items: [] },
      owner_reminders: {
        items: [
          ...REMINDERS.map((r) => (r === REMINDERS[0] ? { ...(r as object), done: true, completedAt: later } : r)),
          reminder(62, "2026-12-29"),
        ],
      },
    });
    await copy.exec(`update ai_memory_proposals set status = 'accepted', decided_at = now() where id = '${id(51)}'`);
    await run(copy, move);

    assert.deepEqual(await statusOf(copy, "ik wil korte antwoorden"), ["withdrawn"]);
    assert.deepEqual(await statusOf(copy, "bob werkt niet op vrijdag"), ["withdrawn"]);
    assert.deepEqual(await statusOf(copy, "nieuw sinds de eerste keer"), ["active"]);
    assert.deepEqual(await statusOf(copy, "klant wil een vaste chef"), ["active"]);
    assert.deepEqual(await statusOf(copy, "één overzicht per week"), ["active"]);
    assert.equal((await doneOf(copy, 31))!.toISOString(), later);
    assert.equal(await doneOf(copy, 62), null);

    const then = await everything(copy);
    await run(copy, move);
    assert.deepEqual(await everything(copy), then);
  });
});

test("run again after the release: what people did in the new tables stays", async () => {
  await onCopy(async (copy) => {
    await run(copy, steps);
    await copy.exec(`
      update ai_facts set status = 'withdrawn', updated_at = now() where statement_norm = 'ik wil korte antwoorden';
      update ai_facts set status = 'replaced', updated_at = now() where statement_norm = 'één overzicht per week';
      update ai_facts set status = 'dismissed', decided_at = now(), updated_at = now() where id = '${id(51)}';
      insert into ai_facts (kind, status, statement, statement_norm, personal_to, source, decided_at)
        values ('preference', 'active', 'Zelf gezegd', 'zelf gezegd', 'anna', 'chat', now());
      update office_reminders set done_at = now() where id = '${id(32)}';
      update office_reminders set done_at = null where id = '${id(42)}';
      update office_reminders set due_at = '2027-01-04 08:00Z', whole_day = false where id = '${id(34)}';
    `);
    const theirs = await everything(copy);
    await run(copy, move);
    assert.deepEqual(await everything(copy), theirs);
  });
});

test("said to the old list after it was taken off or refused: it counts", async () => {
  await onCopy(async (copy) => {
    await run(copy, steps);
    await copy.exec(`
      update ai_facts set status = 'withdrawn', updated_at = now() where statement_norm = 'ik wil korte antwoorden';
      update ai_facts set status = 'dismissed', decided_at = now(), updated_at = now() where id = '${id(51)}';
    `);
    const createdAt = new Date(Date.now() + 60_000).toISOString();
    await lists(copy, {
      "owner_memory:anna": { items: [memory(1, "anna", "Ik wil korte antwoorden", { createdAt }), memory(63, "anna", "Klant wil een vaste chef", { createdAt })] },
    });
    await run(copy, move);
    assert.deepEqual((await statusOf(copy, "ik wil korte antwoorden")).sort(), ["active", "withdrawn"]);
    assert.deepEqual(await statusOf(copy, "klant wil een vaste chef"), ["active"]);

    const then = await everything(copy);
    await run(copy, move);
    assert.deepEqual(await everything(copy), then);
  });
});

test("the last answer to a proposal counts, in whichever table it was given", async () => {
  await onCopy(async (copy) => {
    await copy.exec(`insert into ai_memory_proposals (id, user_id, fact, fact_norm) values
      ('${id(55)}', 'cas', 'Nee in de oude lijst', 'nee in de oude lijst'), ('${id(56)}', 'cas', 'Ja en later vergeten', 'ja en later vergeten')`);
    await run(copy, steps);
    await copy.exec(`
      update ai_memory_proposals set status = 'dismissed', decided_at = now() where id = '${id(55)}';
      update ai_memory_proposals set status = 'accepted', decided_at = now() where id = '${id(56)}';
      update ai_facts set status = 'dismissed', decided_at = now(), updated_at = now() where id = '${id(51)}';
    `);
    // Said to the old list before the refusal in the new table.
    await lists(copy, { "owner_memory:anna": { items: [...ANNA, memory(64, "anna", "Klant wil een vaste chef")] } });
    await run(copy, move);
    assert.deepEqual(await statusOf(copy, "nee in de oude lijst"), ["dismissed"]);
    assert.deepEqual(await statusOf(copy, "ja en later vergeten"), ["withdrawn"]);
    assert.deepEqual(await statusOf(copy, "klant wil een vaste chef"), ["dismissed"]);
  });
});

test("a list that cannot be read stops nothing and takes nothing away", async () => {
  for (const strange of [null, "tekst", 12, [], { items: null }, { items: { a: 1 } }, { items: "x" }, {}]) {
    await onCopy(async (copy) => {
      await run(copy, steps);
      const was = await everything(copy);
      await lists(copy, { "owner_memory:anna": strange, owner_memory: strange, owner_reminders: strange });
      await run(copy, steps);
      assert.deepEqual(await everything(copy), was, JSON.stringify(strange));
    });
  }
});

test("without any list there is nothing to move, and nothing in the log", async () => {
  await onCopy(async (copy) => {
    await copy.exec("delete from business_settings; delete from ai_memory_proposals");
    await run(copy, steps);
    assert.deepEqual(await everything(copy), { facts: [], reminders: [], log: [] });
  });
});

test("the queries on top of the file run on a database from before and say what does not come over", async () => {
  await onCopy(async (copy) => {
    await lists(copy, { "owner_memory:cas": "tekst" });
    const [names, dutch, unreadable, nobody, noDate] = checks;
    assert.equal(checks.length, 5);
    assert.deepEqual(await find(copy, names!), []);
    assert.equal((await find(copy, dutch!)).length, 1);
    assert.deepEqual((await find(copy, unreadable!)).map((r) => r.key), ["owner_memory:cas"]);
    assert.deepEqual(
      (await find(copy, nobody!)).filter((r) => r.person === "weg").map((r) => [r.key, Number(r.count)]).sort(),
      [["owner_memory", 1], ["owner_reminders", 1]],
    );
    assert.deepEqual((await find(copy, noDate!)).map((r) => r.due_at), ["maandag", "infinity", "", "20261224"]);
  });
});

/* ----- the rules of the new tables ----- */

const refused = (values: NewAiFact, rule: string) =>
  assert.rejects(db.insert(aiFacts).values(values).execute(), (e: Error) => `${e.message} ${(e.cause as Error)?.message ?? ""}`.includes(rule));
const said = (statement: string, more: Partial<NewAiFact> = {}): NewAiFact => ({
  kind: "fact", status: "active", statement, statementNorm: statement.toLowerCase(), source: "office", decidedAt: new Date(), ...more,
});

test("a rule names a chef, a client and what it does; a preference is of somebody; what counts was decided", async () => {
  const [chef, client, user] = [await makeChef(), await makeClient(), await makeUser()];
  const pair = { chefId: chef.id, clientId: client.id };
  await refused(said("Geen effect", { kind: "rule", ...pair }), "ai_facts_rule_complete");
  await refused(said("Geen klant", { kind: "rule", chefId: chef.id, effect: "block" }), "ai_facts_rule_complete");
  await refused(said("Van niemand", { kind: "preference" }), "ai_facts_preference_of_somebody");
  await refused(said("Nooit besloten", { ...pair, decidedAt: null }), "ai_facts_active_is_decided");
  await refused(said("x".repeat(301), pair), "ai_facts_statement_length");
  await refused(said("Ander woord", { ...pair, effect: "ban" as never }), "ai_facts_effect_check");
  await db.insert(aiFacts).values([
    said("é".repeat(300), pair),
    said("Wacht nog", { ...pair, status: "proposed", decidedAt: null }),
    said("Kort", { kind: "preference", personalTo: user.id }),
  ]);
});

test("one rule counts per chef and client, and one sentence stands once per person it is about", async () => {
  const [chef, client, other] = [await makeChef(), await makeClient(), await makeClient()];
  const rule = (statement: string, more: Partial<NewAiFact> = {}) => said(statement, { kind: "rule", effect: "block", chefId: chef.id, clientId: client.id, ...more });
  const put = async (values: NewAiFact) => (await db.insert(aiFacts).values(values).onConflictDoNothing().returning()).length;
  assert.equal(await put(rule("Niet meer")), 1);
  assert.equal(await put(rule("Liever niet", { effect: "penalty" })), 0);
  assert.equal(await put(rule("Niet meer", { clientId: other.id })), 1);
  assert.equal(await put(rule("Liever niet", { status: "replaced" })), 1);

  const about = { chefId: chef.id };
  assert.equal(await put(said("Rijdt zelf", { ...about, status: "dismissed" })), 1);
  assert.equal(await put(said("Rijdt zelf", { ...about, status: "proposed" })), 0);
  assert.equal(await put(said("Rijdt zelf", { clientId: client.id })), 1);
  await db.update(aiFacts).set({ status: "withdrawn" });
  assert.equal(await put(said("Rijdt zelf", about)), 1);
});

test("a note is about one chef or one client, and a second import of the same note adds nothing", async () => {
  const [chef, client] = [await makeChef(), await makeClient()];
  const put = async (values: typeof dossierNotes.$inferInsert) => (await db.insert(dossierNotes).values(values).onConflictDoNothing().returning()).length;
  await assert.rejects(put({ body: "Over niemand" }));
  await assert.rejects(put({ body: "Over twee", chefId: chef.id, clientId: client.id }));
  const oldNote = { body: "Belde af", chefId: chef.id, source: "old_system", sourceKey: `${chef.id}:1`, notedOn: "2019-05-03" } as const;
  assert.deepEqual([await put(oldNote), await put(oldNote)], [1, 0]);
  // Notes of the office have no key: the same words twice are two notes.
  assert.deepEqual([await put({ body: "Gebeld", clientId: client.id }), await put({ body: "Gebeld", clientId: client.id })], [1, 1]);
});

test("notes, facts and reminders go with the chef, the client or the user they belong to", async () => {
  const [chef, client, user] = [await makeChef(), await makeClient(), await makeUser()];
  await db.insert(aiFacts).values([said("Chef", { chefId: chef.id, saidBy: user.id }), said("Klant", { clientId: client.id }), said("Ik", { kind: "preference", personalTo: user.id })]);
  await db.insert(dossierNotes).values([{ body: "Chef", chefId: chef.id, authorId: user.id }, { body: "Klant", clientId: client.id }]);
  await db.insert(officeReminders).values({ userId: user.id, body: "Bellen" });
  const left = async () => [(await db.select().from(aiFacts)).map((f) => f.statement).sort(), (await db.select().from(dossierNotes)).map((n) => n.body).sort(), await db.$count(officeReminders)];
  await db.delete(users).where(eq(users.id, user.id));
  assert.deepEqual(await left(), [["Chef", "Klant"], ["Chef", "Klant"], 0]);
  await db.delete(chefs).where(eq(chefs.id, chef.id));
  await db.delete(clients).where(eq(clients.id, client.id));
  assert.deepEqual(await left(), [[], [], 0]);
});
