import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listActivity } from "@/server/activity";
import { sql, type Sql } from "@/server/db/sql";
import { changeMemberRole } from "@/server/organizations";
import { addNote, assignWorkOrder, changeStatus } from "@/server/work-orders";
import { createOrder, createTeam, refusal, type Team } from "../helpers/fixtures";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";

let db: TestDatabase;
let team: Team;
beforeAll(async () => {
  db = await openTestDatabase();
  team = await createTeam(db.app, "logged");
});
afterAll(() => db?.close());

const execute = (query: Sql) => db.app.transaction(team.owner, (tx) => tx.execute(query));
const actions = async () => (await listActivity(db.app, team.owner)).entries.map((entry) => entry.action);

describe("the activity log", () => {
  it("records each change with who did it", async () => {
    const id = await createOrder(db.app, team.manager, { title: "Fix door" });
    await assignWorkOrder(db.app, team.manager, id, team.technician.userId);
    await changeStatus(db.app, team.technician, id, "in_progress");
    await addNote(db.app, team.technician, id, "Private detail");
    await changeMemberRole(db.app, team.owner, { userId: team.manager.userId, role: "owner" });

    const { entries } = await listActivity(db.app, team.owner);
    expect(entries.map((e) => [e.action, e.actor_name, e.order_number, e.person_name])).toEqual([
      ["member.role_changed", "logged-owner", null, "logged-manager"],
      ["note.added", "logged-technician", 1, null],
      ["work_order.status_changed", "logged-technician", 1, null],
      ["work_order.assigned", "logged-manager", 1, "logged-technician"],
      ["work_order.created", "logged-manager", 1, null],
      ["member.added", "logged-owner", null, "logged-technician"],
      ["member.added", "logged-owner", null, "logged-manager"],
      ["organization.created", "logged-owner", null, null],
    ]);
    expect(entries[2]?.detail).toEqual({ from: "open", to: "in_progress" });
    expect(JSON.stringify(entries)).not.toContain("Private detail");
  });

  it("names the first assignee of a new work order", async () => {
    await createOrder(db.app, team.owner, { assigneeId: team.technician.userId });
    const [entry] = (await listActivity(db.app, team.owner)).entries;
    expect(entry).toMatchObject({ action: "work_order.created", person_name: "logged-technician" });
  });

  it("has no entry for a change that was rolled back", async () => {
    const id = await createOrder(db.app, team.owner);
    const before = await actions();
    const failed = db.app.transaction(team.owner, async (tx) => {
      await tx.execute(sql`UPDATE work_orders SET status = 'cancelled' WHERE id = ${id}`);
      throw new Error("something later went wrong");
    });
    await expect(failed).rejects.toThrow("something later");
    expect(await actions()).toEqual(before);
  });

  it("cannot be written, changed or removed by the app", async () => {
    const before = await actions();
    for (const statement of [
      sql`UPDATE activity SET detail = '{}'`,
      sql`DELETE FROM activity`,
      sql`TRUNCATE activity`,
      sql`INSERT INTO activity (org_id, actor_id, action, subject_id)
          VALUES (${team.orgId}, ${team.owner.userId}, 'forged', ${team.orgId})`,
      sql`SELECT log_activity('forged', ${team.orgId}::uuid, '{}'::jsonb)`,
    ]) {
      expect(await refusal(execute(statement))).toBe("42501");
    }
    expect(await actions()).toEqual(before);
  });

  it.each(["UPDATE workdesk.activity SET detail = '{}'", "DELETE FROM workdesk.activity", "TRUNCATE workdesk.activity"])(
    "stops the table owner and an administrator too: %s",
    async (statement) => {
      for (const role of ["workdesk_owner", "NONE"]) {
        await db.admin.run("BEGIN");
        await db.admin.run(`SET LOCAL ROLE ${role}`);
        const outcome = await refusal(db.admin.run(statement));
        await db.admin.run("ROLLBACK");
        expect([role, outcome]).toEqual([role, "WD004"]);
      }
    },
  );
});
