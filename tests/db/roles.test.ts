import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { WorkOrderFilter } from "@/domain/input";
import type { Role } from "@/domain/roles";
import { listActivity } from "@/server/activity";
import { sql, type Sql } from "@/server/db/sql";
import {
  addMember,
  changeMemberRole,
  createOrganization,
  getOrganization,
  leaveOrganization,
  listMembers,
  removeMember,
  type Actor,
} from "@/server/organizations";
import { addNote, assignWorkOrder, changeStatus, getWorkOrder, listWorkOrders } from "@/server/work-orders";
import { createOrder, createTeam, createUser, refusal, type Team } from "../helpers/fixtures";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";

let db: TestDatabase;
let team: Team;
let assigned: string;
let unassigned: string;

beforeAll(async () => {
  db = await openTestDatabase();
  team = await createTeam(db.app, "crew");
  assigned = await createOrder(db.app, team.manager, { title: "Assigned", assigneeId: team.technician.userId });
  unassigned = await createOrder(db.app, team.manager, { title: "Unassigned" });
});
afterAll(() => db?.close());

describe("services", () => {
  const cases: [string, (actor: Actor) => Promise<unknown>, Record<Role, string>][] = [
    [
      "create a work order",
      (actor) => createOrder(db.app, actor),
      { owner: "allowed", manager: "allowed", technician: "forbidden" },
    ],
    [
      "assign a work order",
      (actor) => assignWorkOrder(db.app, actor, assigned, team.technician.userId),
      { owner: "allowed", manager: "allowed", technician: "forbidden" },
    ],
    [
      "read the activity log",
      (actor) => listActivity(db.app, actor),
      { owner: "allowed", manager: "forbidden", technician: "forbidden" },
    ],
    [
      "change a role",
      (actor) => changeMemberRole(db.app, actor, { userId: team.technician.userId, role: "technician" }),
      { owner: "allowed", manager: "forbidden", technician: "forbidden" },
    ],
    [
      "open a work order assigned to the technician",
      (actor) => getWorkOrder(db.app, actor, assigned),
      { owner: "allowed", manager: "allowed", technician: "allowed" },
    ],
    [
      "open a work order nobody is assigned to",
      (actor) => getWorkOrder(db.app, actor, unassigned),
      { owner: "allowed", manager: "allowed", technician: "not_found" },
    ],
    [
      "add a note where nobody is assigned",
      (actor) => addNote(db.app, actor, unassigned, "Hello"),
      { owner: "allowed", manager: "allowed", technician: "not_found" },
    ],
  ];

  it.each(cases)("%s", async (_, operation, expected) => {
    for (const role of ["owner", "manager", "technician"] as const) {
      expect([role, await refusal(operation(team[role]))]).toEqual([role, expected[role]]);
    }
  });

  it("list only assigned work orders for a technician", async () => {
    const { orders } = await listWorkOrders(db.app, team.technician, WorkOrderFilter.parse({ status: "all" }));
    expect(orders.map((order) => order.title)).toEqual(["Assigned"]);
  });
});

// The same rules again, without the application's checks in front.
describe("the database alone", () => {
  const execute = (actor: Actor, query: Sql) => db.app.transaction(actor, (tx) => tx.execute(query));

  it("refuses a work order created by a technician", async () => {
    const insert = sql`INSERT INTO work_orders (org_id, id, number, title, priority, created_by)
      VALUES (${team.orgId}, gen_random_uuid(), 900, 'x', 'low', ${team.technician.userId})`;
    expect(await refusal(execute(team.technician, insert))).toBe("42501");
  });

  it("refuses a technician who hands their work order to someone else", async () => {
    const giveAway = sql`UPDATE work_orders SET assignee_id = ${team.manager.userId} WHERE id = ${assigned}`;
    expect(await refusal(execute(team.technician, giveAway))).toBe("42501");
  });

  it("refuses a manager who promotes themselves, even on the way out", async () => {
    for (const change of [sql`role = 'owner'`, sql`role = 'owner', active = false`]) {
      const promote = sql`UPDATE memberships SET ${change} WHERE user_id = ${team.manager.userId}`;
      expect(await refusal(execute(team.manager, promote))).toBe("42501");
    }
    expect((await getOrganization(db.app, team.manager)).role).toBe("manager");
  });

  it("refuses a note written in someone else's name", async () => {
    const forge = sql`INSERT INTO notes (org_id, id, work_order_id, author_id, body)
      VALUES (${team.orgId}, gen_random_uuid(), ${assigned}, ${team.owner.userId}, 'x')`;
    expect(await refusal(execute(team.technician, forge))).toBe("42501");
  });

  it("shows the activity log to owners only", async () => {
    const count = async (actor: Actor) =>
      (
        await db.app.transaction(actor, (tx) =>
          tx.maybeRow(z.object({ n: z.number() }), sql`SELECT count(*)::int AS n FROM activity`),
        )
      )?.n;
    expect(await count(team.owner)).toBeGreaterThan(0);
    expect(await count(team.manager)).toBe(0);
    expect(await count(team.technician)).toBe(0);
  });

  it("does not show an owner a colleague's password hash or sessions", async () => {
    const colleague = await createUser(db.app, "colleague");
    await db.app.transaction({ userId: colleague.id }, async (tx) => {
      await tx.execute(sql`INSERT INTO credentials (user_id, password_hash) VALUES (${colleague.id}, 'hash')`);
      await tx.execute(sql`INSERT INTO sessions (token_hash, user_id, stage, expires_at)
                           VALUES (${"0".repeat(64)}, ${colleague.id}, 'active', now() + interval '1 day')`);
    });
    await addMember(db.app, team.owner, { email: colleague.email, role: "technician" });
    await db.app.transaction(team.owner, async (tx) => {
      expect(await tx.rows(z.unknown(), sql`SELECT * FROM credentials`)).toEqual([]);
      expect(await tx.rows(z.unknown(), sql`SELECT * FROM sessions`)).toEqual([]);
    });
  });
});

describe("membership changes", () => {
  it("keep at least one owner, even when two owners step down at once", async () => {
    const [a, b] = [await createUser(db.app, "a"), await createUser(db.app, "b")];
    const orgId = await createOrganization(db.app, a.id, "duo");
    const asA = { orgId, userId: a.id };
    const asB = { orgId, userId: b.id };
    await addMember(db.app, asA, { email: b.email, role: "owner" });

    const outcomes = await Promise.all([
      refusal(changeMemberRole(db.app, asA, { userId: a.id, role: "manager" })),
      refusal(changeMemberRole(db.app, asB, { userId: b.id, role: "manager" })),
    ]);
    expect(outcomes.sort()).toEqual(["WD001", "allowed"]);
    const owners = (await listMembers(db.app, asA)).filter((member) => member.role === "owner");
    expect(owners).toHaveLength(1);
  });

  it("end access at once, and keep the person's name on old notes", async () => {
    const crew = await createTeam(db.app, "leavers");
    const order = await createOrder(db.app, crew.owner, { assigneeId: crew.technician.userId });
    await addNote(db.app, crew.technician, order, "Mine");

    expect(await refusal(removeMember(db.app, crew.owner, crew.technician.userId))).toBe("WD002");
    await changeStatus(db.app, crew.technician, order, "in_progress");
    await changeStatus(db.app, crew.technician, order, "done");
    await removeMember(db.app, crew.owner, crew.technician.userId);

    expect(await refusal(getOrganization(db.app, crew.technician))).toBe("not_found");
    await db.app.transaction(crew.technician, async (tx) => {
      expect(await tx.rows(z.unknown(), sql`SELECT * FROM work_orders`)).toEqual([]);
      expect(await tx.rows(z.unknown(), sql`SELECT * FROM notes`)).toEqual([]);
      // Only the ended membership itself, not the colleagues'.
      expect(await tx.rows(z.unknown(), sql`SELECT * FROM memberships`)).toHaveLength(1);
    });
    const { notes } = await getWorkOrder(db.app, crew.owner, order);
    expect(notes.map((note) => note.author_name)).toEqual(["leavers-technician"]);

    const next = await createOrder(db.app, crew.owner);
    expect(await refusal(assignWorkOrder(db.app, crew.owner, next, crew.technician.userId))).toBe("WD003");
  });

  it("let people leave on their own, under the same rules", async () => {
    const crew = await createTeam(db.app, "quitters");
    const order = await createOrder(db.app, crew.owner, { assigneeId: crew.technician.userId });
    // Addressed to the person leaving, who may not be allowed to reassign.
    await expect(leaveOrganization(db.app, crew.technician)).rejects.toThrow("You still have unfinished work orders.");
    await changeStatus(db.app, crew.manager, order, "cancelled");
    await leaveOrganization(db.app, crew.technician);
    expect(await refusal(getOrganization(db.app, crew.technician))).toBe("not_found");
    expect(await refusal(leaveOrganization(db.app, crew.owner))).toBe("WD001");
    expect((await listActivity(db.app, crew.owner)).entries[0]).toMatchObject({
      action: "member.left",
      actor_name: "quitters-technician",
    });
  });

  it("do not tell anyone but an owner whether an email has an account", async () => {
    const crew = await createTeam(db.app, "nosy");
    const stranger = await createUser(db.app, "stranger");
    for (const actor of [crew.manager, crew.technician]) {
      for (const email of [stranger.email, "nobody@example.com"]) {
        expect(await refusal(addMember(db.app, actor, { email, role: "technician" }))).toBe("forbidden");
      }
    }
  });

  it("limit one person to 20 email lookups an hour", async () => {
    const crew = await createTeam(db.app, "curious"); // two of the owner's lookups
    const lookUp = () => refusal(addMember(db.app, crew.owner, { email: "nobody@example.com", role: "manager" }));
    for (let i = 0; i < 18; i++) expect(await lookUp()).toBe("invalid");
    expect(await lookUp()).toBe("rate_limited");
  });

  it("restore a removed member with the new role", async () => {
    const crew = await createTeam(db.app, "returners");
    const person = await createUser(db.app, "again");
    await addMember(db.app, crew.owner, { email: person.email, role: "manager" });
    expect(await refusal(addMember(db.app, crew.owner, { email: person.email, role: "owner" }))).toBe("conflict");
    await removeMember(db.app, crew.owner, person.id);
    await addMember(db.app, crew.owner, { email: person.email, role: "technician" });
    expect((await getOrganization(db.app, { orgId: crew.orgId, userId: person.id })).role).toBe("technician");
  });
});
