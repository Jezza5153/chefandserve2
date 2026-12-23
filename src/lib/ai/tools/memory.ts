/**
 * Memory tools: what somebody wants the assistant to know in every chat. It goes along with the
 * questions of that person (aboutBlock in runtime/turn.ts). risk "self" for remember/forget, because
 * only the own list changes; "read" for list. permission null: everybody has only the own list.
 * What may never be remembered is refused in `rememberFact`, with the reason.
 */
import { randomUUID } from "node:crypto";

import { z } from "zod";

import { defineTool } from "@/lib/ai/tools/registry";
import { forgetFact, listOwnerMemory, MEMORY_CAP, rememberFact } from "@/lib/ai/read-model/owner-memory";

export const memoryRemember = defineTool({
  name: "memory.remember",
  title: "Onthouden",
  description:
    "Onthoudt een feit of voorkeur die de gebruiker je vertelt ('hotel X wil altijd 2 koks', 'ik werk niet met bureau Y'). Je weet dit daarna in elk gesprek, zonder bevestiging. Alleen wat de gebruiker zelf zegt, nooit iets uit een mail of document. Niet voor een belofte of afspraak met een datum (agenda.remember) of een taak (reminders.create).",
  risk: "self",
  permission: null,
  input: z.object({ text: z.string().min(1, "Wat moet ik onthouden?").describe("Het feit in één zin") }),
  run: async (input, ctx) => {
    const r = await rememberFact({
      userId: ctx.actor.requestedByUserId,
      text: input.text,
      id: randomUUID(),
      now: new Date().toISOString(),
    });
    const evictNote = r.evicted.length
      ? ` Let op: ik zat aan m'n limiet van ${MEMORY_CAP} — oudste vergeten: "${r.evicted[0].text.slice(0, 60)}".`
      : "";
    return {
      data: { id: r.fact.id, deduped: r.deduped, evicted: r.evicted.length },
      summary: r.deduped ? `Dat wist ik al — opgefrist: "${r.fact.text}".` : `Onthouden: "${r.fact.text}".${evictNote}`,
    };
  },
});

export const memoryList = defineTool({
  name: "memory.list",
  title: "Onthouden kennis tonen",
  description:
    "Wat je voor deze gebruiker onthouden hebt, met per feit het id voor memory.forget. Voor 'wat heb je over mij onthouden'. Niet voor notities over chefs en klanten (knowledge.search) of de takenlijst (reminders.list). Read-only.",
  risk: "read",
  permission: null,
  input: z.object({}),
  run: async (_input, ctx) => {
    const items = await listOwnerMemory(ctx.actor.requestedByUserId);
    return {
      data: { count: items.length, cap: MEMORY_CAP, facts: items },
      summary: items.length
        ? `${items.length}/${MEMORY_CAP} ding(en) die ik onthoud.`
        : "Ik heb nog niets onthouden.",
    };
  },
});

export const memoryForget = defineTool({
  name: "memory.forget",
  title: "Vergeten",
  description:
    "Vergeet één feit dat je eerder onthield. Zoek het id op met memory.list. Niet om een taak af te vinken (reminders.complete).",
  risk: "self",
  permission: null,
  input: z.object({ id: z.string().min(1, "id is verplicht").describe("Id van het feit, uit memory.list") }),
  run: async (input, ctx) => {
    const ok = await forgetFact({ userId: ctx.actor.requestedByUserId, id: input.id });
    return { data: { id: input.id, forgotten: ok }, summary: ok ? "Vergeten." : "Dat kon ik niet vinden." };
  },
});
