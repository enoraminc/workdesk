import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { listActivity } from "@/server/activity";
import type { Context } from "@/server/db/database";
import { Sql, sql } from "@/server/db/sql";
import { getOrganization, listMembers, listOrganizations } from "@/server/organizations";
import { addNote, assignWorkOrder, changeStatus, getWorkOrder } from "@/server/work-orders";
import { createOrder, createTeam, createUser, refusal, type Team } from "../helpers/fixtures";
import { onServer, openTestDatabase, type TestDatabase } from "../helpers/test-database";

// Two organizations with the same shape. Everything here is one trying to
// reach the other. Most queries are raw SQL on purpose: these tests are about
// what the database refuses when the application code is wrong.

const Row = z.record(z.string(), z.unknown());
const TENANT_TABLES = ["organizations", "memberships", "work_orders", "notes", "activity"] as const;
const orgColumn = (table: string) => (table === "organizations" ? "id" : "org_id");

let db: TestDatabase;
let north: Team;
let south: Team;
let northOrder: string;
let southOrder: string;

beforeAll(async () => {
  db = await openTestDatabase();
  north = await createTeam(db.app, "north");
  south = await createTeam(db.app, "south");
  northOrder = await createOrder(db.app, north.owner, { title: "North secret", assigneeId: north.technician.userId });
  southOrder = await createOrder(db.app, south.owner, { title: "South secret", assigneeId: south.technician.userId });
  await addNote(db.app, north.owner, northOrder, "North note");
  await addNote(db.app, south.owner, southOrder, "South note");
});
afterAll(() => db?.close());

const rows = (context: Context, query: Sql) => db.app.transaction(context, (tx) => tx.rows(Row, query));
const execute = (context: Context, query: Sql) => db.app.transaction(context, (tx) => tx.execute(query));

/** The forgotten WHERE clause. `table` only ever comes from the lists here. */
const everythingIn = (table: string) => new Sql([`SELECT * FROM ${table}`], []);

describe("the app's database role", () => {
  it("is not a superuser, cannot bypass policies and owns nothing", async () => {
    const [role] = await rows(
      {},
      sql`SELECT current_user::text AS name, rolsuper, rolbypassrls,
                 pg_has_role(current_user, 'workdesk_owner', 'MEMBER') AS is_owner,
                 (SELECT count(*)::int FROM pg_class WHERE relowner = pg_roles.oid) AS owned
          FROM pg_roles WHERE rolname = current_user`,
    );
    expect(role).toEqual({
      name: "workdesk_app",
      rolsuper: false,
      rolbypassrls: false,
      is_owner: false,
      owned: 0,
    });
  });

  it("finds row-level security enabled and forced on every table but two known exceptions", async () => {
    const unprotected = await db.admin.query(
      `SELECT relname FROM pg_class
       WHERE relnamespace = 'workdesk'::regnamespace AND relkind IN ('r', 'p')
         AND NOT (relrowsecurity AND relforcerowsecurity)
       ORDER BY relname`,
      [],
    );
    // A new table without protection fails here until someone decides about it.
    expect(unprotected).toEqual([{ relname: "rate_limits" }, { relname: "schema_migrations" }]);
  });
});

describe("a query that forgot its WHERE clause", () => {
  it.each(TENANT_TABLES)("returns only the caller's organization from %s", async (table) => {
    const found = await rows(north.owner, everythingIn(table));
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found.map((row) => row[orgColumn(table)]))).toEqual(new Set([north.orgId]));
  });

  it("returns only colleagues from users", async () => {
    const found = await rows(north.owner, everythingIn("users"));
    expect(found.map((row) => row.id).sort()).toEqual(
      [north.owner.userId, north.manager.userId, north.technician.userId].sort(),
    );
  });

  it.each([...TENANT_TABLES, "users", "credentials", "sessions"])(
    "returns nothing from %s when no user is set",
    async (table) => {
      expect(await rows({}, everythingIn(table))).toEqual([]);
    },
  );

  it("updates only the caller's organization", async () => {
    expect(await execute(north.owner, sql`UPDATE work_orders SET updated_at = now()`)).toBe(1);
  });

  it("leaks once row-level security is off, so the tests above do test it", async () => {
    const titles = async () =>
      (await rows(north.owner, sql`SELECT title FROM work_orders ORDER BY title`)).map((row) => row.title);

    expect(await titles()).toEqual(["North secret"]);
    await db.admin.run("ALTER TABLE workdesk.work_orders DISABLE ROW LEVEL SECURITY");
    try {
      expect(await titles()).toEqual(["North secret", "South secret"]);
    } finally {
      await db.admin.run("ALTER TABLE workdesk.work_orders ENABLE ROW LEVEL SECURITY");
    }
    expect(await titles()).toEqual(["North secret"]);
  });
});

describe("claiming an organization the user does not belong to", () => {
  const intruder = () => ({ userId: north.owner.userId, orgId: south.orgId });

  it.each(TENANT_TABLES)("shows none of its rows in %s", async (table) => {
    const found = await rows(intruder(), everythingIn(table));
    expect(found.filter((row) => row[orgColumn(table)] === south.orgId)).toEqual([]);
  });

  it("gets the same answer from every service as for an unknown organization", async () => {
    const unknown = { userId: north.owner.userId, orgId: randomUUID() };
    for (const actor of [intruder(), unknown]) {
      expect(await refusal(getOrganization(db.app, actor))).toBe("not_found");
      expect(await refusal(listMembers(db.app, actor))).toBe("not_found");
      expect(await refusal(listActivity(db.app, actor))).toBe("not_found");
      expect(await refusal(createOrder(db.app, actor))).toBe("not_found");
      expect(await refusal(getWorkOrder(db.app, actor, southOrder))).toBe("not_found");
    }
  });

  it("does not let the user add themselves as a member", async () => {
    const join = sql`INSERT INTO memberships (org_id, user_id, role)
                     VALUES (${south.orgId}, ${north.owner.userId}, 'owner')`;
    expect(await refusal(execute(intruder(), join))).toBe("42501");
  });
});

describe("reaching another organization's rows by id", () => {
  it("cannot read, change or annotate its work order", async () => {
    expect(await refusal(getWorkOrder(db.app, north.owner, southOrder))).toBe("not_found");
    expect(await refusal(changeStatus(db.app, north.owner, southOrder, "in_progress"))).toBe("not_found");
    expect(await refusal(assignWorkOrder(db.app, north.owner, southOrder, null))).toBe("not_found");
    expect(await refusal(addNote(db.app, north.owner, southOrder, "hello"))).toBe("not_found");
  });

  it("matches no rows in raw SQL", async () => {
    const id = southOrder;
    expect(await rows(north.owner, sql`SELECT * FROM work_orders WHERE id = ${id}`)).toEqual([]);
    expect(await execute(north.owner, sql`UPDATE work_orders SET status = 'cancelled' WHERE id = ${id}`)).toBe(0);
  });

  it("cannot insert a row labelled as the other organization", async () => {
    const insert = sql`INSERT INTO work_orders (org_id, id, number, title, priority, created_by)
                       VALUES (${south.orgId}, ${randomUUID()}, 99, 'planted', 'low', ${north.owner.userId})`;
    expect(await refusal(execute(north.owner, insert))).toBe("42501");
  });

  it("cannot move its own row into the other organization", async () => {
    const move = sql`UPDATE work_orders SET org_id = ${south.orgId} WHERE id = ${northOrder}`;
    expect(await refusal(execute(north.owner, move))).toBe("42501");
  });

  it("cannot delete anything, even its own rows", async () => {
    for (const statement of [
      sql`DELETE FROM work_orders`,
      sql`DELETE FROM notes`,
      sql`DELETE FROM memberships`,
      sql`DELETE FROM organizations`,
    ]) {
      expect(await refusal(execute(north.owner, statement))).toBe("42501");
    }
  });
});

describe("references between tenant tables", () => {
  const FOREIGN_KEY_VIOLATION = "23503";

  it("cannot assign a work order to a member of another organization", async () => {
    const assign = assignWorkOrder(db.app, north.owner, northOrder, south.technician.userId);
    expect(await refusal(assign)).toBe(FOREIGN_KEY_VIOLATION);
  });

  it("cannot create a work order assigned to a member of another organization", async () => {
    const create = createOrder(db.app, north.owner, { assigneeId: south.technician.userId });
    expect(await refusal(create)).toBe(FOREIGN_KEY_VIOLATION);
  });

  const crossNote = () => [north.orgId, randomUUID(), southOrder, north.owner.userId] as const;

  it("cannot attach a note to another organization's work order", async () => {
    const [org, id, order, author] = crossNote();
    const attach = sql`INSERT INTO notes (org_id, id, work_order_id, author_id, body)
                       VALUES (${org}, ${id}, ${order}, ${author}, 'x')`;
    expect(await refusal(execute(north.owner, attach))).toBe("42501");
  });

  it("holds for an administrator too, who is not subject to policies", async () => {
    const attach = db.admin.query(
      `INSERT INTO workdesk.notes (org_id, id, work_order_id, author_id, body) VALUES ($1, $2, $3, $4, 'x')`,
      [...crossNote()],
    );
    expect(await refusal(attach)).toBe(FOREIGN_KEY_VIOLATION);
  });

  it("includes org_id in every foreign key between tenant tables", async () => {
    const keys = (await db.admin.query(
      `SELECT conrelid::regclass::text AS source, pg_get_constraintdef(oid) AS definition
       FROM pg_constraint WHERE contype = 'f' AND connamespace = 'workdesk'::regnamespace`,
      [],
    )) as { source: string; definition: string }[];
    const betweenTenantTables = keys.filter((key) => /REFERENCES \S*(memberships|work_orders|notes)\(/.test(key.definition));
    expect(betweenTenantTables.length).toBeGreaterThanOrEqual(5);
    for (const key of betweenTenantTables) {
      expect(key.definition).toMatch(/^FOREIGN KEY \(org_id, \w+\) REFERENCES \S+\(org_id, \w+\)/);
    }
  });
});

describe("the transaction context", () => {
  // Every transaction sets every value, so leftovers would be overwritten. They
  // must not exist in the first place. The embedded database has one connection,
  // shared with `admin`, which makes leftovers visible there. server.test.ts
  // does the same for a connection pool.
  const leftovers = () =>
    db.admin.query(
      `SELECT coalesce(current_setting('app.user_id', true), '') AS user_id,
              coalesce(current_setting('app.org_id', true), '') AS org_id`,
      [],
    );

  it.skipIf(onServer)("does not outlive its transaction", async () => {
    await rows(north.owner, everythingIn("work_orders"));
    expect(await leftovers()).toEqual([{ user_id: "", org_id: "" }]);
  });

  it.skipIf(onServer)("does not outlive a failed transaction", async () => {
    await expect(execute(north.owner, sql`SELECT 1 / 0`)).rejects.toThrow("division by zero");
    expect(await leftovers()).toEqual([{ user_id: "", org_id: "" }]);
  });

  it("keeps parallel requests from different organizations apart", async () => {
    const requests = Array.from({ length: 40 }, async (_, i) => {
      const team = i % 2 ? north : south;
      const found = await rows(team.owner, sql`SELECT org_id FROM work_orders`);
      return found.length === 1 && found[0]?.org_id === team.orgId;
    });
    expect(await Promise.all(requests)).toEqual(Array(40).fill(true));
  });
});

describe("a person in two organizations", () => {
  it("lists both, and sees one at a time", async () => {
    const shared = await createUser(db.app, "shared");
    for (const team of [north, south]) {
      await execute(
        team.owner,
        sql`INSERT INTO memberships (org_id, user_id, role) VALUES (${team.orgId}, ${shared.id}, 'manager')`,
      );
    }
    const mine = await listOrganizations(db.app, shared.id);
    expect(mine.map((org) => org.name)).toEqual(["north", "south"]);

    const titlesIn = (orgId: string) => rows({ userId: shared.id, orgId }, sql`SELECT title FROM work_orders`);
    expect(await titlesIn(north.orgId)).toEqual([{ title: "North secret" }]);
    expect(await titlesIn(south.orgId)).toEqual([{ title: "South secret" }]);
  });
});

describe("the table owner", () => {
  it("is subject to policies too, because they are forced", async () => {
    await db.admin.run("SET ROLE workdesk_owner");
    try {
      for (const table of ["work_orders", "notes", "activity", "memberships", "users"]) {
        expect(await db.admin.query(`SELECT * FROM workdesk.${table}`, [])).toEqual([]);
      }
    } finally {
      await db.admin.run("RESET ROLE");
    }
  });
});
