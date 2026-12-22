import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { sql, type Sql } from "@/server/db/sql";
import { getOrganization, type Actor } from "@/server/organizations";
import { createOrder, createTeam, createUser, refusal, type Team } from "../helpers/fixtures";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";

// What the app's role could do if someone found a way to run their own SQL
// through it, or if a service forgot a check. No service is involved here.

const DENIED = "42501";
let db: TestDatabase;
let north: Team;
let south: Team;
let order: string;

beforeAll(async () => {
  db = await openTestDatabase();
  north = await createTeam(db.app, "north");
  south = await createTeam(db.app, "south");
  order = await createOrder(db.app, north.owner, { title: "Unassigned" });
});
afterAll(() => db?.close());

const execute = (actor: Partial<Actor>, query: Sql) => db.app.transaction(actor, (tx) => tx.execute(query));

describe("functions that run with the owner's rights", () => {
  it("are out of reach, except the one that every policy needs", async () => {
    const callable = await db.admin.query(
      `SELECT proname FROM pg_proc
       WHERE pronamespace = 'workdesk'::regnamespace AND prosecdef
         AND has_function_privilege('workdesk_app', oid, 'EXECUTE')`,
      [],
    );
    expect(callable).toEqual([{ proname: "active_role" }]);
  });

  it("cannot be attached to a temporary table, which the app cannot create either", async () => {
    const insider = { userId: north.technician.userId, orgId: south.orgId };
    const attack = db.app.transaction(insider, async (tx) => {
      await tx.execute(sql`CREATE TEMP TABLE organizations (id uuid, name text)`);
      await tx.execute(sql`CREATE TRIGGER t AFTER INSERT ON pg_temp.organizations
                           FOR EACH ROW EXECUTE FUNCTION workdesk.after_organization_created()`);
      await tx.execute(sql`INSERT INTO pg_temp.organizations VALUES (${south.orgId}, 'x')`);
    });
    expect(await refusal(attack)).toBe(DENIED);
    expect(await refusal(getOrganization(db.app, insider))).toBe("not_found");
  });

  it("are protected twice: either right alone would not be enough", async () => {
    const [row] = (await db.admin.query(
      `SELECT has_database_privilege('workdesk_app', current_database(), 'TEMPORARY') AS temporary,
              has_function_privilege('workdesk_app', 'workdesk.after_organization_created()', 'EXECUTE') AS attach`,
      [],
    )) as { temporary: boolean; attach: boolean }[];
    expect(row).toEqual({ temporary: false, attach: false });
  });
});

describe("policies and column rights, with no service in front", () => {
  it("a manager cannot add an owner", async () => {
    const person = await createUser(db.app, "friend");
    const add = sql`INSERT INTO memberships (org_id, user_id, role) VALUES (${north.orgId}, ${person.id}, 'owner')`;
    expect(await refusal(execute(north.manager, add))).toBe(DENIED);
  });

  // Two layers stop this, so each is tested alone: opening one must fail a test.
  it.each([
    ["technician", "manager"],
    ["manager", "technician"],
  ] as const)("a %s cannot end the membership of a %s", async (caller, colleague) => {
    const team = await createTeam(db.app, `leave-${caller}`);
    const { userId } = team[colleague];
    const end = sql`UPDATE memberships SET active = false WHERE user_id = ${userId}`;
    expect(await execute(team[caller], end)).toBe(0); // the policy hides the row

    // An administrator skips the policies, so only the trigger is left.
    const pastThePolicies = db.admin.run(
      `SELECT set_config('app.user_id', '${team[caller].userId}', true),
              set_config('app.org_id', '${team.orgId}', true);
       UPDATE workdesk.memberships SET active = false WHERE user_id = '${userId}'`,
    );
    expect(await refusal(pastThePolicies)).toBe(DENIED);
    expect(await db.admin.query("SELECT active FROM workdesk.memberships WHERE user_id = $1", [userId])).toEqual([
      { active: true },
    ]);
  });

  it("nobody can create a work order in someone else's name", async () => {
    const forge = sql`INSERT INTO work_orders (org_id, id, number, title, priority, created_by)
      VALUES (${north.orgId}, ${randomUUID()}, 901, 'x', 'low', ${north.owner.userId})`;
    expect(await refusal(execute(north.manager, forge))).toBe(DENIED);
  });

  it.each([
    ["a work order's title", sql`UPDATE work_orders SET title = 'changed'`],
    ["a work order's number", sql`UPDATE work_orders SET number = 7`],
    ["a work order's creator", sql`UPDATE work_orders SET created_by = assignee_id`],
    ["whose membership it is", sql`UPDATE memberships SET user_id = gen_random_uuid()`],
    ["a company's name", sql`UPDATE organizations SET name = 'changed'`],
    ["a person's email", sql`UPDATE users SET email = 'other@example.com'`],
    ["a note", sql`UPDATE notes SET body = 'changed'`],
  ])("not even an owner can rewrite %s", async (_, statement) => {
    expect(await refusal(execute(north.owner, statement))).toBe(DENIED);
  });

  it("a technician who claims every work order gets none", async () => {
    const claim = sql`UPDATE work_orders SET assignee_id = ${north.technician.userId}`;
    expect(await execute(north.technician, claim)).toBe(0);
  });

  it("a technician cannot take order numbers", async () => {
    expect(await execute(north.technician, sql`UPDATE organizations SET next_order_number = 500`)).toBe(0);
  });

  it("nobody can register, or open a session, as another user", async () => {
    const user = sql`INSERT INTO users (id, email, display_name) VALUES (${randomUUID()}, 'x@example.com', 'x')`;
    expect(await refusal(execute(north.owner, user))).toBe(DENIED);
    const session = sql`INSERT INTO sessions (token_hash, user_id, stage, expires_at)
      VALUES (${"1".repeat(64)}, ${south.owner.userId}, 'active', now() + interval '1 day')`;
    expect(await refusal(execute(north.owner, session))).toBe(DENIED);
  });

  it("a user in two companies sees both memberships and names, but one company's work", async () => {
    const both = await createUser(db.app, "both");
    for (const team of [north, south]) {
      const add = sql`INSERT INTO memberships (org_id, user_id, role) VALUES (${team.orgId}, ${both.id}, 'manager')`;
      await execute(team.owner, add);
    }
    await createOrder(db.app, south.owner, { title: "South order" });
    await db.app.transaction({ userId: both.id, orgId: north.orgId }, async (tx) => {
      const Any = z.record(z.string(), z.unknown());
      const memberships = await tx.rows(Any, sql`SELECT * FROM memberships`);
      const elsewhere = memberships.filter((row) => row.org_id !== north.orgId);
      expect(elsewhere).toMatchObject([{ org_id: south.orgId, user_id: both.id }]);
      expect(await tx.rows(Any, sql`SELECT name FROM organizations ORDER BY name`)).toEqual([
        { name: "north" },
        { name: "south" },
      ]);
      expect(await tx.rows(Any, sql`SELECT id FROM work_orders`)).toEqual([{ id: order }]);
    });
  });
});
