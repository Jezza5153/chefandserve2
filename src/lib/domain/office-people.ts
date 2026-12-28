/** The people who work at the office, by the name others use for them. */
import { and, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

const plain = (text: string) => text.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

/** Everybody who works here, by name. */
export async function officePeople(): Promise<{ id: string; name: string; email: string }[]> {
  const people = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(and(eq(users.kind, "internal"), eq(users.status, "active")));
  return people.map((user) => ({ ...user, name: user.name?.trim() || user.email })).sort((a, b) => a.name.localeCompare(b.name, "nl"));
}

/** One colleague by (part of) the name or by mail address. Throws in words when it is nobody or could be two. */
export async function findColleague(said: string): Promise<{ id: string; name: string }> {
  const people = await officePeople();
  const wanted = plain(said);
  const exact = people.filter(({ name, email }) => plain(name) === wanted || plain(email) === wanted);
  const words = wanted.split(/\s+/).filter(Boolean);
  const partly = people.filter(({ name }) => words.length > 0 && words.every((word) => plain(name).split(/\s+/).includes(word)));
  const found = exact.length > 0 ? exact : partly;
  if (found.length === 1) return { id: found[0]!.id, name: found[0]!.name };
  const names = (list: typeof people) => list.map(({ name }) => name).join(", ");
  throw new Error(
    found.length > 1
      ? `Er zijn meer collega's met die naam: ${names(found)}. Vraag wie het is.`
      : `Er werkt niemand op kantoor met de naam "${said.trim()}". Wel: ${names(people)}.`,
  );
}
