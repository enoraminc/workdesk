import { randomUUID } from "node:crypto";
import { z } from "zod";
import { can, ROLES, type Permission, type Role } from "@/domain/roles";
import type { Database, Transaction } from "./db/database";
import { sql } from "./db/sql";
import { countAttempt, type Limit } from "./auth/rate-limit";
import { AppError, databaseErrorCode } from "./errors";

/** The signed-in user, acting in one organization. Neither is trusted yet. */
export type Actor = { userId: string; orgId: string };

/**
 * Opens a transaction for a user in an organization. The role comes from the
 * database inside that same transaction, never from the caller, so a member
 * who was removed a second ago is already out.
 *
 * A non-member gets the same answer as for an organization that does not exist.
 */
export async function inOrganization<T>(
  db: Database,
  actor: Actor,
  work: (tx: Transaction, role: Role) => Promise<T>,
): Promise<T> {
  return db.transaction(actor, async (tx) => {
    const row = await tx.maybeRow(
      z.object({ role: z.enum(ROLES).nullable() }),
      sql`SELECT active_role() AS role`,
    );
    if (!row?.role) throw new AppError("not_found", "Organization not found.");
    return work(tx, row.role);
  });
}

export function requirePermission(role: Role, permission: Permission): void {
  if (!can(role, permission)) {
    throw new AppError("forbidden", "You do not have permission to do that.");
  }
}

const Organization = z.object({ id: z.uuid(), name: z.string(), role: z.enum(ROLES) });
export type Organization = z.output<typeof Organization>;

export async function listOrganizations(db: Database, userId: string): Promise<Organization[]> {
  return db.transaction({ userId }, (tx) =>
    tx.rows(
      Organization,
      sql`SELECT o.id, o.name, m.role
          FROM memberships m JOIN organizations o ON o.id = m.org_id
          WHERE m.user_id = ${userId} AND m.active
          ORDER BY o.name, o.id`,
    ),
  );
}

export async function getOrganization(db: Database, actor: Actor): Promise<Organization> {
  return inOrganization(db, actor, async (tx, role) => {
    const row = await tx.maybeRow(
      z.object({ name: z.string() }),
      sql`SELECT name FROM organizations WHERE id = ${actor.orgId}`,
    );
    if (!row) throw new AppError("not_found", "Organization not found.");
    return { id: actor.orgId, name: row.name, role };
  });
}

/** A trigger makes the creator its first owner in the same transaction. */
export async function createOrganization(db: Database, userId: string, name: string): Promise<string> {
  const orgId = randomUUID();
  await db.transaction({ userId, orgId }, (tx) =>
    tx.execute(sql`INSERT INTO organizations (id, name) VALUES (${orgId}, ${name})`),
  );
  return orgId;
}

const Member = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
  role: z.enum(ROLES),
});
export type Member = z.output<typeof Member>;

export async function listMembers(db: Database, actor: Actor): Promise<Member[]> {
  return inOrganization(db, actor, (tx) =>
    tx.rows(
      Member,
      sql`SELECT u.id, u.display_name AS name, u.email, m.role
          FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.org_id = ${actor.orgId} AND m.active
          ORDER BY u.display_name, u.id`,
    ),
  );
}

/** Looking up an email tells whether it has an account, so it is not unlimited. */
const LOOKUPS: Limit = { name: "member-lookup", attempts: 20, minutes: 60 };

/**
 * Adds someone who already has an account, or restores a removed member.
 * Returns whose account it was. Emails are not verified, so whoever adds a
 * person should check that this is who they expected.
 */
export async function addMember(
  db: Database,
  actor: Actor,
  input: { email: string; role: Role },
): Promise<{ name: string; since: Date }> {
  await inOrganization(db, actor, (_, role) => Promise.resolve(requirePermission(role, "members.manage")));
  await countAttempt(db, LOOKUPS, actor.userId);

  const user = await db.transaction({ lookupEmail: input.email }, (tx) =>
    tx.maybeRow(
      z.object({ id: z.uuid(), display_name: z.string(), created_at: z.date() }),
      sql`SELECT id, display_name, created_at FROM users WHERE email = ${input.email}`,
    ),
  );
  if (!user) {
    throw new AppError("invalid", "No account uses that email. Ask the person to sign up first.");
  }

  await inOrganization(db, actor, async (tx) => {
    const added = await tx.execute(
      sql`INSERT INTO memberships (org_id, user_id, role)
          VALUES (${actor.orgId}, ${user.id}, ${input.role})
          ON CONFLICT (org_id, user_id) DO UPDATE SET role = excluded.role, active = true
            WHERE NOT memberships.active`,
    );
    if (added === 0) throw new AppError("conflict", "That person is already a member.");
  });
  return { name: user.display_name, since: user.created_at };
}

export async function changeMemberRole(
  db: Database,
  actor: Actor,
  input: { userId: string; role: Role },
): Promise<void> {
  await updateMember(db, actor, sql`role = ${input.role}`, input.userId);
}

/** Everyone may leave, on the same conditions as being removed. */
export async function leaveOrganization(db: Database, actor: Actor): Promise<void> {
  try {
    await inOrganization(db, actor, (tx) =>
      tx.execute(
        sql`UPDATE memberships SET active = false WHERE org_id = ${actor.orgId} AND user_id = ${actor.userId}`,
      ),
    );
  } catch (error) {
    if (databaseErrorCode(error) !== "WD002") throw error;
    // The general message for this code speaks to an owner removing someone else.
    throw new AppError(
      "conflict",
      "You still have unfinished work orders. Finish them, or have a manager reassign them, before you leave.",
    );
  }
}

export async function removeMember(db: Database, actor: Actor, userId: string): Promise<void> {
  await updateMember(db, actor, sql`active = false`, userId);
}

async function updateMember(
  db: Database,
  actor: Actor,
  change: ReturnType<typeof sql>,
  userId: string,
): Promise<void> {
  await inOrganization(db, actor, async (tx, role) => {
    requirePermission(role, "members.manage");
    const changed = await tx.execute(
      sql`UPDATE memberships SET ${change}
          WHERE org_id = ${actor.orgId} AND user_id = ${userId} AND active`,
    );
    if (changed === 0) throw new AppError("not_found", "Member not found.");
  });
}
