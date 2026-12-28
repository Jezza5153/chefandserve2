/**
 * Who does the old system mean? A client or chef is found on the old number first, then on
 * the name. Never on how much two names look alike: that once linked two different hotels.
 * No single answer means no answer, and a person decides.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";

import type { db } from "@/lib/db/client";
import { chefs, clients, externalRefs } from "@/lib/db/schema";
import type { TxConn } from "@/lib/db/tx";
import { kenmerkendeWoorden } from "@/lib/domain/legacy-match";

/** `external_refs.provider` for everything that carries a number of the old system. */
export const OLD_SYSTEM = "shiftmanager";

type Kind = "client" | "chef";
type Known = { id: string; name: string; oldNumber: string | null };
/** How the file names somebody. Either half may be empty. */
export type Asked = { number: string; name: string };
export type Match =
  | { id: string; name: string; how: "number" | "name"; oldNumber: string | null }
  | { problem: string };

const plain = (name: string) =>
  name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
/** "B.V." and "BV" are one word, and so are both ways to write an apostrophe. */
const words = (name: string) =>
  new Set(plain(name).replace(/[.'’‘`]/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean));

function oneHoldsTheOther(kind: Kind, a: string, b: string): boolean {
  const [short, long] = [words(a), words(b)].sort((x, y) => x.size - y.size);
  if (![...short].every((word) => long.has(word))) return false;
  // "Hotel" alone, or only a first name, says nothing about who it is.
  return kind === "chef" ? short.size > 1 : kenmerkendeWoorden([...short].join(" ")).size > 0;
}

/**
 * Answers for one set of files. `asked` holds every name in them: when two of those lead to
 * the same record here, at most one can be right.
 */
export function makeMatcher(kind: Kind, known: Known[], asked: Asked[]): (who: Asked) => Match {
  const label = kind === "client" ? "klant" : "chef";
  /** The name as it stands here, or the code from the address of the page. */
  const sameName = (name: string) =>
    name ? known.filter((k) => k.id === name.trim() || plain(k.name) === plain(name)) : [];

  type Found = { found: Known; how: "number" | "name"; exact: boolean };
  const find = (who: Asked): Found | string => {
    const same = sameName(who.name);
    const near = same.length ? same : known.filter((k) => oneHoldsTheOther(kind, k.name, who.name));
    const linked = who.number ? known.filter((k) => k.oldNumber === who.number) : [];
    if (linked.length) {
      // One debtor of the old system can be several clients here. Then the name has to say which.
      const found = linked.length === 1 ? linked[0] : linked.find((k) => same.includes(k));
      if (!found) return `dat oude nummer hoort bij ${linked.map((k) => k.name).join(" en ")}`;
      // The number of one venue can stand with the name of its sister, or of the whole company.
      const others = same.includes(found) ? [] : near.filter((k) => k !== found);
      if (others.length) return `het oude nummer hoort bij ${found.name}, maar de naam past bij ${others.map((k) => k.name).join(", ")}`;
      return { found, how: "number", exact: true };
    }
    if (!who.name) return "niet gevonden, en er staat geen naam bij";
    if (near.length !== 1) {
      return near.length ? `past bij meer dan een: ${near.map((k) => k.name).join(", ")}` : "niet gevonden";
    }
    if (who.number && near[0].oldNumber) return `${near[0].name} hoort al bij oud nummer ${near[0].oldNumber}`;
    return { found: near[0], how: "name", exact: same.length === 1 };
  };

  const different = new Map(asked.map((who) => [`${who.number}|${who.name}`, who]));
  const claims = [...different.values()].flatMap((who) => {
    const answer = find(who);
    return typeof answer === "string" ? [] : [{ ...who, ...answer }];
  });
  /** Somebody else in the file who means the same record, or has the same number. */
  const rivalOf = (who: Asked, { found, exact }: Found) =>
    claims.find((c) => {
      if (c.found.id !== found.id) return !exact && c.number !== "" && c.number === who.number;
      const other = c.number && who.number ? c.number !== who.number : plain(c.name) !== plain(who.name);
      return other && (c.exact || !exact);
    });

  return (who) => {
    const called = [who.name && `"${who.name}"`, who.number && `(oud nummer ${who.number})`].filter(Boolean).join(" ");
    const answer = find(who);
    if (typeof answer === "string") return { problem: `${label} ${called}: ${answer}` };
    const rival = answer.how === "name" && rivalOf(who, answer);
    if (rival) {
      return { problem: `${label} ${called}: kan ${answer.found.name} zijn, maar "${rival.name}" in hetzelfde bestand ook` };
    }
    return { ...answer.found, how: answer.how };
  };
}

/** Everybody the old system can mean. Removed records are left out. */
export async function loadKnown(conn: typeof db | TxConn): Promise<Record<Kind, Known[]>> {
  const refs = await conn
    .select({ kind: externalRefs.entityType, id: externalRefs.entityId, number: externalRefs.externalId })
    .from(externalRefs)
    .where(and(eq(externalRefs.provider, OLD_SYSTEM), inArray(externalRefs.entityType, ["client", "chef"])));
  const numbers = new Map(refs.map((r) => [`${r.kind}:${r.id}`, r.number]));
  const withNumber = (kind: Kind, rows: { id: string; name: string }[]) =>
    rows.map((r) => ({ ...r, oldNumber: numbers.get(`${kind}:${r.id}`) ?? null }));
  const clientRows = await conn
    .select({ id: clients.id, name: clients.companyName })
    .from(clients)
    .where(isNull(clients.deletedAt));
  const chefRows = await conn.select({ id: chefs.id, name: chefs.fullName }).from(chefs).where(isNull(chefs.deletedAt));
  return { client: withNumber("client", clientRows), chef: withNumber("chef", chefRows) };
}
