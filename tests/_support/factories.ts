/** Small, valid rows for tests. Pass only what the test is about. */
import { db } from "@/lib/db/client";
import {
  chefs,
  clients,
  permissions,
  placements,
  rolePermissions,
  roles,
  shiftHours,
  shifts,
  userRoles,
  users,
} from "@/lib/db/schema";
import { CATALOG, ROLE_GRANTS } from "@/lib/rbac/catalog";

import { login } from "./preload";

type New<T extends { $inferInsert: unknown }> = Partial<T["$inferInsert"]>;

let n = 0;
const next = () => ++n;

export async function makeUser(v: New<typeof users> = {}) {
  const i = next();
  const [row] = await db
    .insert(users)
    .values({ email: `user${i}@test.invalid`, name: `User ${i}`, kind: "internal", ...v })
    .returning();
  return row!;
}

export async function makeClient(v: New<typeof clients> = {}) {
  const [row] = await db
    .insert(clients)
    .values({ companyName: `Hotel ${next()}`, email: `hotel${n}@test.invalid`, ...v })
    .returning();
  return row!;
}

export async function makeChef(v: New<typeof chefs> = {}) {
  const [row] = await db
    .insert(chefs)
    .values({ fullName: `Chef ${next()}`, email: `chef${n}@test.invalid`, status: "active", ...v })
    .returning();
  return row!;
}

/** A shift tomorrow, eight hours long. */
export async function makeShift(v: New<typeof shifts> & { clientId: string }) {
  const startsAt = v.startsAt ?? new Date(Date.now() + 24 * 3600_000);
  const [row] = await db
    .insert(shifts)
    .values({
      startsAt,
      endsAt: new Date(startsAt.getTime() + 8 * 3600_000),
      roleNeeded: "sous_chef",
      status: "open",
      ...v,
    })
    .returning();
  return row!;
}

export async function makePlacement(v: New<typeof placements> & { shiftId: string; chefId: string }) {
  const [row] = await db
    .insert(placements)
    .values({ status: "confirmed", ...v })
    .returning();
  return row!;
}

/** Eight approved hours: 28 euro for the chef, 45 euro for the client. */
export async function makeHours(
  v: New<typeof shiftHours> & { placementId: string; shiftId: string; chefId: string; clientId: string },
) {
  const startedAt = v.startedAt ?? new Date("2026-10-12T08:00:00Z");
  const [row] = await db
    .insert(shiftHours)
    .values({
      startedAt,
      endedAt: new Date(startedAt.getTime() + 8 * 3600_000),
      workedMinutes: 480,
      chefRateCents: 2800,
      clientRateCents: 4500,
      status: "admin_approved",
      ...v,
    })
    .returning();
  return row!;
}

/** A client, a chef, a filled shift and the confirmed placement between them. */
export async function makeJob(v: { shift?: New<typeof shifts>; placement?: New<typeof placements> } = {}) {
  const client = await makeClient();
  const chef = await makeChef();
  const shift = await makeShift({ clientId: client.id, status: "filled", ...v.shift });
  const placement = await makePlacement({ shiftId: shift.id, chefId: chef.id, ...v.placement });
  return { client, chef, shift, placement };
}

/** With the rights of the catalogue, or with these. Every role once in a test. */
export async function giveRole(userId: string, key: string, grants = ROLE_GRANTS[key] ?? []): Promise<void> {
  const [role] = await db.insert(roles).values({ key, label: key }).returning();
  await db.insert(userRoles).values({ userId, roleId: role!.id });
  for (const grant of grants) {
    const { resource, action } = CATALOG.find((p) => p.key === grant)!;
    // Another role can have the same right already.
    const [right] = await db
      .insert(permissions)
      .values({ resource, action })
      .onConflictDoUpdate({ target: [permissions.resource, permissions.action], set: { resource } })
      .returning();
    await db.insert(rolePermissions).values({ roleId: role!.id, permissionId: right!.id });
  }
}

/**
 * Log in as a new user. With a role such as "owner" the user gets exactly the rights of the
 * catalogue; `grants` replaces them, for a role somebody made in the admin.
 */
export async function signIn(
  v: { role?: string; grants?: string[]; user?: New<typeof users> } = {},
): Promise<typeof users.$inferSelect> {
  const user = await makeUser({ status: "active", ...v.user });
  if (v.role) await giveRole(user.id, v.role, v.grants);
  login.session = {
    expires: "2099-01-01T00:00:00Z",
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      kind: user.kind,
      roles: v.role ? [v.role] : [],
      hasPassword: true,
      totpEnabled: true,
    },
  };
  return user;
}

/** Where an action sent the user, for actions that end in `redirect()`. */
export async function redirectOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (e) {
    const digest = (e as { digest?: string }).digest;
    if (digest?.startsWith("NEXT_REDIRECT")) return digest.split(";")[2]!;
    throw e;
  }
  throw new Error("Expected a redirect");
}

/** For a text made for one person: nobody in particular, with these rights. */
export const readerWith = (...rights: string[]) => ({ userId: "nobody", rights: new Set(rights) });
