import { z } from "zod";
import { ROLES } from "@/domain/roles";
import { STATUSES } from "@/domain/status";
import type { Database } from "./db/database";
import { sql } from "./db/sql";
import { inOrganization, requirePermission, type Actor } from "./organizations";

export const PAGE_SIZE = 50;

// One shape per action, matching what the triggers in
// db/migrations/004_activity_log.sql write.
const Entry = z.intersection(
  z.object({
    id: z.coerce.number(),
    at: z.date(),
    actor_name: z.string(),
    subject_id: z.uuid(),
    /** The person a membership or assignment change was about. */
    person_name: z.string().nullable(),
    order_number: z.number().nullable(),
  }),
  z.discriminatedUnion("action", [
    z.object({ action: z.literal("organization.created"), detail: z.object({ name: z.string() }) }),
    z.object({ action: z.literal("member.added"), detail: z.object({ role: z.enum(ROLES) }) }),
    z.object({
      action: z.literal("member.role_changed"),
      detail: z.object({ from: z.enum(ROLES), to: z.enum(ROLES) }),
    }),
    z.object({ action: z.literal("member.removed"), detail: z.object({}) }),
    z.object({ action: z.literal("member.left"), detail: z.object({}) }),
    z.object({ action: z.literal("member.restored"), detail: z.object({}) }),
    z.object({ action: z.literal("work_order.created"), detail: z.object({ title: z.string() }) }),
    z.object({ action: z.literal("work_order.assigned"), detail: z.object({}) }),
    z.object({
      action: z.literal("work_order.status_changed"),
      detail: z.object({ from: z.enum(STATUSES), to: z.enum(STATUSES) }),
    }),
    z.object({ action: z.literal("note.added"), detail: z.object({}) }),
  ]),
);
export type ActivityEntry = z.output<typeof Entry>;

export async function listActivity(
  db: Database,
  actor: Actor,
  before?: number,
): Promise<{ entries: ActivityEntry[]; hasMore: boolean }> {
  const found = await inOrganization(db, actor, (tx, role) => {
    requirePermission(role, "activity.read");
    return tx.rows(
      Entry,
      sql`SELECT a.id, a.at, a.action, a.subject_id, a.detail,
                 actor.display_name AS actor_name,
                 person.display_name AS person_name,
                 w.number AS order_number
          FROM activity a
          JOIN users actor ON actor.id = a.actor_id
          LEFT JOIN users person ON person.id =
            CASE a.action
              WHEN 'work_order.assigned' THEN (a.detail ->> 'to')::uuid
              WHEN 'work_order.created' THEN (a.detail ->> 'assignee')::uuid
              ELSE a.subject_id
            END
          LEFT JOIN work_orders w ON w.org_id = a.org_id AND w.id = a.subject_id
          WHERE a.org_id = ${actor.orgId} ${before ? sql`AND a.id < ${before}` : sql``}
          ORDER BY a.id DESC
          LIMIT ${PAGE_SIZE + 1}`,
    );
  });
  return { entries: found.slice(0, PAGE_SIZE), hasMore: found.length > PAGE_SIZE };
}
