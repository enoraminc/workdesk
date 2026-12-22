import { randomUUID } from "node:crypto";
import { z } from "zod";
import { PRIORITIES, type WorkOrderFilter, type WorkOrderInput } from "@/domain/input";
import { canReassign, STATUS_LABELS, STATUSES, transitionsFrom, type Status } from "@/domain/status";
import type { Database, Transaction } from "./db/database";
import { sql } from "./db/sql";
import { AppError } from "./errors";
import { inOrganization, requirePermission, type Actor } from "./organizations";

// The queries below filter by org_id because it is clear and uses the indexes.
// Isolation does not depend on it: row-level security applies the same filter
// again, and tests/db/isolation.test.ts runs queries that leave it out.

export const PAGE_SIZE = 50;

const Summary = z.object({
  id: z.uuid(),
  number: z.number(),
  title: z.string(),
  location: z.string(),
  priority: z.enum(PRIORITIES),
  status: z.enum(STATUSES),
  due_on: z.string().nullable(),
  overdue: z.boolean(),
  assignee_id: z.uuid().nullable(),
  assignee_name: z.string().nullable(),
});
export type WorkOrderSummary = z.output<typeof Summary>;

const SUMMARY_COLUMNS = sql`
  w.id, w.number, w.title, w.location, w.priority, w.status, w.due_on::text,
  coalesce(w.due_on < current_date AND w.status NOT IN ('done', 'cancelled'), false) AS overdue,
  w.assignee_id, assignee.display_name AS assignee_name`;

export async function listWorkOrders(
  db: Database,
  actor: Actor,
  filter: WorkOrderFilter,
): Promise<{ orders: WorkOrderSummary[]; hasMore: boolean }> {
  const conditions = [sql`w.org_id = ${actor.orgId}`];
  if (filter.status === "unfinished") conditions.push(sql`w.status NOT IN ('done', 'cancelled')`);
  else if (filter.status !== "all") conditions.push(sql`w.status = ${filter.status}`);
  if (filter.assignee === "none") conditions.push(sql`w.assignee_id IS NULL`);
  else if (filter.assignee) conditions.push(sql`w.assignee_id = ${filter.assignee}`);
  if (filter.q) {
    // strpos, not LIKE: a % or _ in the search box is just a character.
    conditions.push(
      sql`(strpos(lower(w.title), lower(${filter.q})) > 0
           OR strpos(lower(w.location), lower(${filter.q})) > 0
           OR w.number::text = ${filter.q})`,
    );
  }
  if (filter.before) conditions.push(sql`w.number < ${filter.before}`);

  const found = await inOrganization(db, actor, (tx) =>
    tx.rows(
      Summary,
      sql`SELECT ${SUMMARY_COLUMNS}
          FROM work_orders w LEFT JOIN users assignee ON assignee.id = w.assignee_id
          WHERE ${conditions.reduce((all, next) => sql`${all} AND ${next}`)}
          ORDER BY w.number DESC
          LIMIT ${PAGE_SIZE + 1}`,
    ),
  );
  return { orders: found.slice(0, PAGE_SIZE), hasMore: found.length > PAGE_SIZE };
}

const Detail = Summary.extend({
  description: z.string(),
  created_at: z.date(),
  created_by_name: z.string(),
});
const Note = z.object({
  id: z.uuid(),
  body: z.string(),
  author_name: z.string(),
  created_at: z.date(),
});
export type WorkOrder = z.output<typeof Detail> & { notes: z.output<typeof Note>[] };

export async function getWorkOrder(db: Database, actor: Actor, id: string): Promise<WorkOrder> {
  return inOrganization(db, actor, async (tx) => {
    const order = await tx.maybeRow(
      Detail,
      sql`SELECT ${SUMMARY_COLUMNS}, w.description, w.created_at, creator.display_name AS created_by_name
          FROM work_orders w
          JOIN users creator ON creator.id = w.created_by
          LEFT JOIN users assignee ON assignee.id = w.assignee_id
          WHERE w.org_id = ${actor.orgId} AND w.id = ${id}`,
    );
    if (!order) throw notFound();
    const notes = await tx.rows(
      Note,
      sql`SELECT n.id, n.body, n.created_at, author.display_name AS author_name
          FROM notes n JOIN users author ON author.id = n.author_id
          WHERE n.org_id = ${actor.orgId} AND n.work_order_id = ${id}
          ORDER BY n.created_at, n.id`,
    );
    return { ...order, notes };
  });
}

export async function createWorkOrder(db: Database, actor: Actor, input: WorkOrderInput): Promise<string> {
  const id = randomUUID();
  await inOrganization(db, actor, async (tx, role) => {
    requirePermission(role, "work_order.create");
    // The UPDATE locks the counter, so numbers are unique and have no gaps.
    const counter = await tx.maybeRow(
      z.object({ number: z.number() }),
      sql`UPDATE organizations SET next_order_number = next_order_number + 1
          WHERE id = ${actor.orgId} RETURNING next_order_number - 1 AS number`,
    );
    await tx.execute(
      sql`INSERT INTO work_orders
            (org_id, id, number, title, description, location, priority, due_on, assignee_id, created_by)
          VALUES
            (${actor.orgId}, ${id}, ${counter?.number}, ${input.title}, ${input.description},
             ${input.location}, ${input.priority}, ${input.dueOn}, ${input.assigneeId}, ${actor.userId})`,
    );
  });
  return id;
}

export async function assignWorkOrder(
  db: Database,
  actor: Actor,
  id: string,
  assigneeId: string | null,
): Promise<void> {
  await inOrganization(db, actor, async (tx, role) => {
    requirePermission(role, "work_order.assign");
    const { status } = await lockWorkOrder(tx, actor, id);
    if (!canReassign(status)) {
      throw new AppError("conflict", `This work order is ${STATUS_LABELS[status].toLowerCase()}.`);
    }
    if (assigneeId === null && status !== "open") {
      throw new AppError("conflict", "Work that has started needs an assignee.");
    }
    await tx.execute(
      sql`UPDATE work_orders SET assignee_id = ${assigneeId}, updated_at = now()
          WHERE org_id = ${actor.orgId} AND id = ${id}`,
    );
  });
}

/** Returns the status the work order ended up in, which can differ when reopening. */
export async function changeStatus(db: Database, actor: Actor, id: string, to: Status): Promise<Status> {
  return inOrganization(db, actor, async (tx, role) => {
    const order = await lockWorkOrder(tx, actor, id);
    if (!transitionsFrom(order.status, role).some((transition) => transition.to === to)) {
      throw new AppError(
        "conflict",
        `This work order is ${STATUS_LABELS[order.status].toLowerCase()} and you cannot change it to ${STATUS_LABELS[to].toLowerCase()}.`,
      );
    }
    if (to === "in_progress" && order.assignee_id === null) {
      throw new AppError("conflict", "Assign someone before starting work.");
    }
    if (order.status === "done" && (await hasLeft(tx, actor, order.assignee_id))) {
      await tx.execute(
        sql`UPDATE work_orders SET status = 'open', assignee_id = NULL, updated_at = now()
            WHERE org_id = ${actor.orgId} AND id = ${id}`,
      );
      return "open";
    }
    await tx.execute(
      sql`UPDATE work_orders SET status = ${to}, updated_at = now()
          WHERE org_id = ${actor.orgId} AND id = ${id}`,
    );
    return to;
  });
}

export async function addNote(db: Database, actor: Actor, workOrderId: string, body: string): Promise<void> {
  await inOrganization(db, actor, async (tx) => {
    // Policies already refuse a note on a hidden work order. Looking first
    // gives "not found" instead of a permission error.
    const visible = await tx.maybeRow(
      z.object({ id: z.uuid() }),
      sql`SELECT id FROM work_orders WHERE org_id = ${actor.orgId} AND id = ${workOrderId}`,
    );
    if (!visible) throw notFound();
    await tx.execute(
      sql`INSERT INTO notes (org_id, id, work_order_id, author_id, body)
          VALUES (${actor.orgId}, ${randomUUID()}, ${workOrderId}, ${actor.userId}, ${body})`,
    );
  });
}

/** Takes the membership lock first, so the answer stays true until commit. */
async function hasLeft(tx: Transaction, actor: Actor, userId: string | null): Promise<boolean> {
  await tx.execute(sql`SELECT lock_membership(${actor.orgId}::uuid)`);
  const member = await tx.maybeRow(
    z.object({ active: z.boolean() }),
    sql`SELECT active FROM memberships WHERE org_id = ${actor.orgId} AND user_id = ${userId}`,
  );
  return member?.active === false;
}

/** Holds the row until commit, so two status changes cannot pass each other. */
async function lockWorkOrder(tx: Transaction, actor: Actor, id: string) {
  const order = await tx.maybeRow(
    z.object({ status: z.enum(STATUSES), assignee_id: z.uuid().nullable() }),
    sql`SELECT status, assignee_id FROM work_orders
        WHERE org_id = ${actor.orgId} AND id = ${id} FOR UPDATE`,
  );
  if (!order) throw notFound();
  return order;
}

function notFound(): AppError {
  return new AppError("not_found", "Work order not found.");
}
