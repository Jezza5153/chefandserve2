/** Finds which chefs, clients and shifts a piece of a chat is about, so it can be erased with them. */
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";

const ID = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi;

export type Subject = { kind: "chef" | "client" | "shift"; id: string };

/** Every id counts. One of a placement, hours, an invoice or a request leads to the people it belongs to. */
export async function subjectsIn(text: string): Promise<Subject[]> {
  const found = [...new Set(text.toLowerCase().match(ID))];
  if (found.length === 0) return [];
  const { rows } = await db.execute(sql`
    with ids as (select value as id from jsonb_array_elements_text(${JSON.stringify(found)}::jsonb)),
    placed as (
      select chef_id, shift_id from placements where id in (select id from ids)
      union select chef_id, shift_id from shift_hours where id in (select id::uuid from ids)
    ),
    planned as (select linked_chef_id, linked_client_id, linked_shift_id from agenda_events where id in (select id::uuid from ids)),
    billed as (select id, client_id from invoices where id in (select id::uuid from ids)),
    shift as (
      select id, client_id from shifts where id in (
        select id from ids
        union select shift_id from placed
        union select linked_shift_id from planned
        union select shift_id from client_shift_change_requests where id in (select id::uuid from ids)
        union select shift_id from escalations where id in (select id::uuid from ids)
      )
    )
    select 'shift' as kind, id from shift
    union select 'client', client_id from shift
    union select 'client', id from clients where id in (select id from ids)
    union select 'client', client_id from billed
    union select 'client', linked_client_id from planned where linked_client_id is not null
    union select 'chef', h.chef_id from invoice_lines l join shift_hours h on h.id = l.shift_hours_id where l.invoice_id in (select id from billed)
    union select 'chef', id from chefs where id in (select id from ids)
    union select 'chef', chef_id from placed
    union select 'chef', linked_chef_id from planned where linked_chef_id is not null
    union select 'chef', chef_id from profile_change_requests where id in (select id::uuid from ids)
    union select 'chef', chef_id from profile_suggestions where id in (select id::uuid from ids)
    union select 'chef', chef_id from chef_invoices where id in (select id::uuid from ids)
    union select 'chef', chef_id from chef_expense_claims where id in (select id::uuid from ids)
    union select 'chef', chef_id from chef_vacation_requests where id in (select id::uuid from ids)`);
  return rows as Subject[];
}
