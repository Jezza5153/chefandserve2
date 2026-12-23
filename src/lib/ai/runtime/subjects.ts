/** Finds which chefs, clients and shifts a piece of a chat is about, so it can be erased with them. */
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";

const ID = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi;

export type Subject = { kind: "chef" | "client" | "shift"; id: string };

/** Every id counts. One of a placement, hours or a request leads to the people it belongs to. */
export async function subjectsIn(text: string): Promise<Subject[]> {
  const found = [...new Set(text.toLowerCase().match(ID))];
  if (found.length === 0) return [];
  const { rows } = await db.execute(sql`
    with ids as (select value as id from jsonb_array_elements_text(${JSON.stringify(found)}::jsonb)),
    placed as (
      select chef_id, shift_id from placements where id in (select id from ids)
      union select chef_id, shift_id from shift_hours where id in (select id::uuid from ids)
    ),
    shift as (
      select id, client_id from shifts where id in (
        select id from ids
        union select shift_id from placed
        union select shift_id from client_shift_change_requests where id in (select id::uuid from ids)
      )
    )
    select 'shift' as kind, id from shift
    union select 'client', client_id from shift
    union select 'client', id from clients where id in (select id from ids)
    union select 'chef', id from chefs where id in (select id from ids)
    union select 'chef', chef_id from placed
    union select 'chef', chef_id from profile_change_requests where id in (select id::uuid from ids)`);
  return rows as Subject[];
}
