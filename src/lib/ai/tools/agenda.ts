/**
 * Agenda tools — the owner's verbal reality captured into the system (FLYWHEEL).
 *
 * Maarten's promises live in his head and his WhatsApp: "ik beloofde Daniel vrijdag
 * vrij", "morgen Hilton terugbellen". agenda.remember turns that sentence into an
 * agenda_events row (visible on the dashboard Vandaag-strip, the planning page and
 * the calendar feed); agenda.vandaag reads the day back. Same registry conventions
 * as reminders.*: remember = risk "self" (internal work item, nothing leaves the
 * building), vandaag = read.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/lib/db/client";
import { chefs, clients } from "@/lib/db/schema";
import { defineTool } from "@/lib/ai/tools/registry";
import { createAgendaEvent, agendaEventLabel } from "@/lib/domain/agenda-events";
import { agendaToday } from "@/lib/ai/read-model/agenda";
import { amsterdamMidnightUtc } from "@/lib/roster-format";

export const agendaVandaag = defineTool({
  name: "agenda.vandaag",
  title: "Wat staat er vandaag op mijn agenda",
  description:
    "De agenda van vandaag (en als je wilt morgen): intakegesprekken, opvolgingen, interne herinneringen en beloftes, met de chef of klant die erbij hoort. Voor 'wat staat er vandaag op mijn agenda / wat heb ik beloofd'. Niet voor de eigen takenlijst (reminders.list) en niet voor het werk dat op kantoor wacht (planner.cockpit). Read-only.",
  risk: "read",
  permission: { resource: "planning", action: "read" },
  input: z.object({
    includeTomorrow: z.boolean().optional().describe("Ook morgen meenemen. Standaard nee"),
  }),
  run: async (input) => {
    const items = await agendaToday({ includeTomorrow: input.includeTomorrow === true });
    return {
      data: { count: items.length, items },
      summary:
        items.length === 0
          ? "Niets op de agenda — geen open afspraken of beloftes."
          : `${items.length} agendapunt(en) — eerstvolgende: ${items[0]!.title}.`,
    };
  },
});

export const agendaRemember = defineTool({
  name: "agenda.remember",
  title: "Belofte of afspraak vastleggen",
  description:
    "Legt een belofte of afspraak vast als agendapunt: 'ik beloofde chef X vrijdag vrij te houden', 'morgen hotel Y terugbellen', 'vrijdag het contract mailen'. Geef een korte titel en een datum, en koppel de chef of klant als er een naam valt: dan staat de belofte ook op hun dossier. Het punt staat op het dashboard, in de planning en in de agenda. Er gaat niets naar de chef of klant. Niet voor een losse taak zonder afspraak (reminders.create), een feit om te onthouden (memory.remember) of een gesprek dat al geweest is (contacts.log).",
  risk: "self",
  permission: { resource: "planning", action: "write" },
  input: z.object({
    title: z.string().min(3).max(200).describe("Kort en concreet, bv. 'Chef X vrijdag vrij houden'"),
    date: z.string().optional().describe("Datum als JJJJ-MM-DD. Weglaten = vandaag"),
    time: z.string().optional().describe("Tijd als UU:MM, Nederlandse tijd. Weglaten = 09:00"),
    notes: z.string().max(500).optional().describe("Toelichting voor kantoor"),
    linkedChefId: z.string().optional().describe("Id van de chef om wie het gaat (uuid), uit chefs.find"),
    linkedClientId: z.string().optional().describe("Id van de klant om wie het gaat (uuid), uit clients.find"),
  }),
  run: async (input, ctx) => {
    const day = input.date?.trim() || new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`"${input.date}" is geen geldige datum (JJJJ-MM-DD)`);
    const time = input.time?.trim() || "09:00";
    if (!/^\d{2}:\d{2}$/.test(time)) throw new Error(`"${input.time}" is geen geldige tijd (UU:MM)`);
    // Amsterdam wall clock, DST-correct (the SPOED-page lesson: a hardcoded +02:00
    // is wrong from late October to late March).
    const [hh, mm] = time.split(":").map(Number);
    const startsAt = new Date(amsterdamMidnightUtc(day).getTime() + hh! * 3600e3 + mm! * 60e3);

    // Linked ids are FK-constrained — a hallucinated id would raise a raw 23503. Validate
    // first so the model gets a correctable Dutch error instead.
    if (input.linkedChefId) {
      const [c] = await db.select({ id: chefs.id }).from(chefs).where(eq(chefs.id, input.linkedChefId)).limit(1);
      if (!c) throw new Error("chefId bestaat niet — zoek het juiste id met chefs.find");
    }
    if (input.linkedClientId) {
      const [c] = await db.select({ id: clients.id }).from(clients).where(eq(clients.id, input.linkedClientId)).limit(1);
      if (!c) throw new Error("clientId bestaat niet — zoek het juiste id met clients.find");
    }

    const row = await createAgendaEvent({
      type: "internal_reminder",
      startsAt,
      title: input.title,
      notes: input.notes ?? null,
      linkedChefId: input.linkedChefId || null,
      linkedClientId: input.linkedClientId || null,
      createdBy: ctx.actor.requestedByUserId,
    });
    return {
      data: { id: row.id, title: row.title, startsAt: row.startsAt, type: agendaEventLabel(row.type) },
      summary: `Vastgelegd: "${row.title}" op ${day} ${time}. Staat op je dashboard en in de agenda.`,
    };
  },
});
