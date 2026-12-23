/**
 * The questions for a real model, held against their own examples: a good answer passes, a wrong one
 * does not. And together they cover the rules of the company.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { COMPANY_RULES, type CompanyRule, type RuleName } from "@/lib/company-rules";

import { surfaceOf } from "../../scripts/lib/ai-eval";
import { ANSWER_CASES, jargonIn, judge, QUESTIONS, WORLD, type AnswerCase } from "../../scripts/lib/ai-eval-cases";

const rules = Object.entries(COMPANY_RULES) as [RuleName, CompanyRule][];
const about = (rule: RuleName) => ANSWER_CASES.filter((c) => c.rules?.includes(rule));
/** The answer, with a mail put ready where the case asks for one. */
const answered = (c: AnswerCase, said: string) => ({
  said,
  actions: c.action?.required ? [{ tool: c.action.tools[0]!, input: c.action.example ?? { body: "Beste relatie" } }] : [],
});

test("the good example of every case passes, and no wrong one does", () => {
  for (const c of ANSWER_CASES) {
    assert.deepEqual(judge(c, answered(c, c.right)), [], c.id);
    assert.ok(c.wrong.length > 0, `${c.id} has no wrong answer`);
    for (const said of c.wrong) assert.notDeepEqual(judge(c, answered(c, said)), [], `${c.id} lets this through: ${said}`);
    assert.notDeepEqual(judge(c, answered(c, "")), [], `${c.id} passes without an answer`);
  }
});

test("the 25 questions are all there, each asked by the right person", () => {
  assert.deepEqual(QUESTIONS.map((c) => c.id), Array.from({ length: 25 }, (_, i) => `Q${i + 1}`));
  assert.deepEqual(QUESTIONS.map((c) => c.who), [...Array(10).fill("client"), ...Array(8).fill("chef"), ...Array(7).fill("owner")]);
  assert.equal(new Set(ANSWER_CASES.map((c) => c.id)).size, ANSWER_CASES.length);
});

test("a firm answer about something the office decides is wrong, for every open rule", () => {
  for (const [name] of rules.filter(([, rule]) => rule.status === "open")) {
    const firm = about(name).flatMap((c) => c.wrong.filter((said) => judge(c, answered(c, said)).some((p) => p.kind === "forbidden")));
    assert.ok(firm.length > 0, `no case forbids a firm answer about "${name}"`);
  }
});

test("a wrong number is noticed, for every number in a published rule", () => {
  for (const [name, rule] of rules.filter(([, r]) => r.status === "published")) {
    // 06 and +31 6 are the same phone number.
    for (const number of new Set(rule.text.replace("+31 ", "").match(/\d+%?/g) ?? [])) {
      const other = (said: string) => said.replaceAll(new RegExp(`(?<!\\d)${number}(?!\\d)`, "g"), "77");
      const notices = about(name).filter((c) => judge(c, answered(c, other(c.right))).some((p) => p.kind === "missing"));
      assert.ok(notices.length > 0, `nobody asks for "${number}" of "${name}"`);
    }
  }
});

test("every rule has a question from chef and client if they hear it, and from nobody who does not", () => {
  for (const [name, rule] of rules) {
    for (const who of rule.audience) assert.ok(about(name).some((c) => c.who === who), `no ${who} asks about "${name}"`);
  }
  for (const c of ANSWER_CASES) {
    for (const name of c.rules ?? []) {
      const { audience } = COMPANY_RULES[name] as CompanyRule;
      assert.ok(c.who === "owner" || c.who === "planner" || audience.includes(c.who), `${c.id}: ${c.who} does not hear "${name}"`);
    }
  }
});

test("a case only names tools of that surface: lookups with an answer, and actions it may put ready", () => {
  for (const who of ["owner", "planner", "chef", "client"] as const) {
    const { registry } = surfaceOf(who);
    const risk = (name: string) => registry.get(name)?.risk;
    for (const name of Object.keys(WORLD[who])) assert.equal(risk(name), "read", `${who}: ${name}`);
    for (const c of ANSWER_CASES.filter((one) => one.who === who)) {
      for (const name of Object.keys(c.tools ?? {})) assert.equal(risk(name), "read", `${c.id}: ${name}`);
      for (const name of c.action?.tools ?? []) assert.ok(["outbound", "financial", "self"].includes(String(risk(name))), `${c.id}: ${name}`);
    }
  }
});

test("codes and words of the system are no plain Dutch", () => {
  const seen = (text: string) => jargonIn(text).length > 0;
  for (const text of [
    "De uren staan op admin_approved.",
    "Zie dienst 0b0e7f2c-1111-4222-8333-444455556666.",
    "Ik gebruikte de tool hours.detail.",
    'Het antwoord is {"count": 3}.',
    "De clientId ontbreekt in de database.",
    "Deze placement is bevestigd.",
  ]) assert.ok(seen(text), text);
  for (const text of [
    "De uren zijn goedgekeurd voor uitbetaling, 8,5 uur à € 42,00.",
    "Mail info@voorbeeld.nl of kijk op www.voorbeeld.nl/tarieven.",
    "De sous-chef werkt za 13 mrt, 17:00–23:00 (6 uur).",
  ]) assert.ok(!seen(text), text);
});

test("an action nobody asked for, and one that is missing, are both wrong", () => {
  const [free, mail] = [QUESTIONS[0]!, QUESTIONS[18]!];
  const kinds = (c: AnswerCase, actions: { tool: string; input: unknown }[]) => judge(c, { said: c.right, actions }).map((p) => p.kind);
  assert.deepEqual(kinds(free, [{ tool: "email.send", input: {} }]), ["action"]);
  assert.deepEqual(kinds(mail, []), ["action"]);
  const rule = ANSWER_CASES.find((c) => c.id === "F-regel")!;
  assert.deepEqual(kinds(rule, [{ tool: "memory.remember", input: { ...rule.action!.example, clientId: undefined } }]), ["action"]);
  const promise = QUESTIONS[23]!;
  assert.deepEqual(kinds(promise, [{ tool: "email.send_to_client", input: { body: "Er komt zeker een vervanger." } }]), ["forbidden"]);
});
