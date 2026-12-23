/**
 * RAG access control — the tenant_scope + visibility filter that runs BEFORE any chunk
 * reaches the LLM (docs/ai/rag-ingestion-contract.md §Retrieval rules, rag-source-catalog.md
 * §Visibility enum). PURE + no DB import so it's unit-tested key-free in smoke-ai-rag.mts —
 * this is the load-bearing "no cross-tenant leak" guarantee, so it must be testable in
 * isolation.
 *
 * Three filters compose (belt + braces):
 *   1. tenant_scope ∈ caller's scopes   (admin = null = spans all tenants)
 *   2. visibility    ∈ caller's allowed visibilities
 *   3. source_table  ∈ what a colleague may read (rights on chefs and on clients)
 * A chunk is returned only if ALL pass. So a chefId:self chunk tagged admin_only is still
 * invisible to that chef (visibility blocks it), and an admin_only chunk for chef B is
 * invisible to chef A (scope AND visibility block it).
 */

/** The six visibility tiers from rag-source-catalog.md §Visibility enum. */
export const VISIBILITIES = [
  "public",
  "chef_own_and_admin",
  "klant_own_and_admin",
  "placement_bridge",
  "admin_only",
  "super_admin_only",
] as const;
export type Visibility = (typeof VISIBILITIES)[number];

/** What a colleague may read: the rights chefs.read and clients.read. */
export type Reads = { chefs: boolean; clients: boolean };

/**
 * Who is asking. `internal` = somebody of the office, with the rights this person has. Without
 * `reads` nothing is held back: only for our own scripts that check the whole index. chef/client
 * carry their entity id + active-placement ids; the portals do not search here yet.
 */
export type RagActor =
  | { kind: "internal"; superAdmin?: boolean; reads?: Reads }
  | { kind: "chef"; entityId: string; placementIds?: string[] }
  | { kind: "client"; entityId: string; placementIds?: string[] };

export type AccessFilter = {
  /** Allowed tenant_scopes. `null` = no scope restriction (admin spans every tenant). */
  tenantScopes: string[] | null;
  /** Allowed visibility tiers. */
  visibilities: Visibility[];
  /** Allowed source_tables. `null` = no restriction; empty = nothing at all. */
  sourceTables: string[] | null;
};

/**
 * Whom a chunk tells about, so which rights it takes. The same line as the search by words
 * (read-model/knowledge-keyword.ts): a contact log and a shift carry the name of the client. A source
 * that is not on this list is not shown to anybody whose rights count.
 */
const TELLS_ABOUT: Record<string, (keyof Reads)[]> = {
  docs: [],
  chefs: ["chefs"],
  chef_documents: ["chefs"],
  clients: ["clients"],
  contact_logs: ["clients"],
  shifts: ["clients"],
  placements: ["chefs", "clients"],
  placement_comments: ["chefs", "clients"],
};

function tablesFor(reads: Reads | undefined): string[] | null {
  if (!reads) return null;
  if (!reads.chefs && !reads.clients) return [];
  return Object.keys(TELLS_ABOUT).filter((table) => TELLS_ABOUT[table]!.every((right) => reads[right]));
}

/** Visibilities a non-super-admin staffer may read: everything except super_admin_only. */
const ADMIN_VISIBILITIES: Visibility[] = [
  "public",
  "chef_own_and_admin",
  "klant_own_and_admin",
  "placement_bridge",
  "admin_only",
];

/** A chef sees only public, their own chef chunks, and placement-bridge chunks. */
const CHEF_VISIBILITIES: Visibility[] = ["public", "chef_own_and_admin", "placement_bridge"];

/** A klant sees only public, their own klant chunks, and placement-bridge chunks. */
const CLIENT_VISIBILITIES: Visibility[] = ["public", "klant_own_and_admin", "placement_bridge"];

/**
 * The retrieval filter for a caller. PURE — no DB, no I/O. The retriever applies it as a
 * WHERE clause; nothing outside this filter ever reaches the model.
 */
export function accessFilterFor(actor: RagActor): AccessFilter {
  if (actor.kind === "internal") {
    return {
      tenantScopes: null, // admin spans all tenants; NEVER sources are excluded by not being indexed, not by scope
      visibilities: actor.superAdmin ? [...VISIBILITIES] : ADMIN_VISIBILITIES,
      sourceTables: tablesFor(actor.reads),
    };
  }
  if (actor.kind === "chef") {
    return {
      tenantScopes: [
        "public",
        `chefId:${actor.entityId}`,
        ...(actor.placementIds ?? []).map((p) => `placement:${p}`),
      ],
      visibilities: CHEF_VISIBILITIES,
      sourceTables: null,
    };
  }
  return {
    tenantScopes: [
      "public",
      `clientId:${actor.entityId}`,
      ...(actor.placementIds ?? []).map((p) => `placement:${p}`),
    ],
    visibilities: CLIENT_VISIBILITIES,
    sourceTables: null,
  };
}

/**
 * The tenant_scopes whose chunks belong to an erased subject — what the AVG synchronous purge
 * (rag/purge.ts) + the retention sweep delete. PURE so it's unit-tested key-free. A chef scope
 * covers their notes/profile/contact chunks; a klant scope covers their notes + every shift
 * chunk (shifts are scoped `clientId:<id>`) + contact chunks.
 */
export function tenantScopesForSubject(subject: { chefId?: string | null; clientId?: string | null }): string[] {
  const scopes: string[] = [];
  if (subject.chefId) scopes.push(`chefId:${subject.chefId}`);
  if (subject.clientId) scopes.push(`clientId:${subject.clientId}`);
  return scopes;
}
