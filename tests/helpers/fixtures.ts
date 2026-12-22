import { randomUUID } from "node:crypto";
import type { WorkOrderInput } from "@/domain/input";
import type { Role } from "@/domain/roles";
import type { Database } from "@/server/db/database";
import { sql } from "@/server/db/sql";
import { AppError, databaseErrorCode } from "@/server/errors";
import { addMember, createOrganization, type Actor } from "@/server/organizations";
import { createWorkOrder } from "@/server/work-orders";

let counter = 0;

/** A user without credentials: hashing a password per user would be slow. */
export async function createUser(db: Database, name = "Person"): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  const email = `${name.toLowerCase()}-${++counter}@example.com`;
  await db.transaction({ userId: id }, (tx) =>
    tx.execute(sql`INSERT INTO users (id, email, display_name) VALUES (${id}, ${email}, ${name})`),
  );
  return { id, email };
}

export type Team = { orgId: string } & Record<Role, Actor>;

/** An organization with one member in each role. */
export async function createTeam(db: Database, name: string): Promise<Team> {
  const ownerId = (await createUser(db, `${name}-owner`)).id;
  const orgId = await createOrganization(db, ownerId, name);
  const owner = { orgId, userId: ownerId };
  const member = async (role: Role): Promise<Actor> => {
    const user = await createUser(db, `${name}-${role}`);
    await addMember(db, owner, { email: user.email, role });
    return { orgId, userId: user.id };
  };
  return { orgId, owner, manager: await member("manager"), technician: await member("technician") };
}

export function createOrder(db: Database, actor: Actor, input: Partial<WorkOrderInput> = {}): Promise<string> {
  return createWorkOrder(db, actor, {
    title: "Test order",
    description: "",
    location: "",
    priority: "normal",
    dueOn: null,
    assigneeId: null,
    ...input,
  });
}

/** What a refused operation failed with: an AppError kind or a Postgres code. */
export async function refusal(operation: Promise<unknown>): Promise<string> {
  try {
    await operation;
  } catch (error) {
    if (error instanceof AppError) return error.kind;
    const code = databaseErrorCode(error);
    if (code) return code;
    throw error;
  }
  return "allowed";
}
