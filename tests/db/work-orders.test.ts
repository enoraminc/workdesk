import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkOrderFilter } from "@/domain/input";
import type { Status } from "@/domain/status";
import { sql } from "@/server/db/sql";
import { removeMember } from "@/server/organizations";
import { assignWorkOrder, changeStatus, getWorkOrder, listWorkOrders } from "@/server/work-orders";
import { createOrder, createTeam, refusal, type Team } from "../helpers/fixtures";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";

let db: TestDatabase;
let team: Team;
beforeAll(async () => {
  db = await openTestDatabase();
  team = await createTeam(db.app, "orders");
});
afterAll(() => db?.close());

describe("status changes", () => {
  it("follow a work order from open to done", async () => {
    const id = await createOrder(db.app, team.manager, { assigneeId: team.technician.userId });
    for (const to of ["in_progress", "on_hold", "in_progress", "done"] satisfies Status[]) {
      await changeStatus(db.app, team.technician, id, to);
    }
    expect((await getWorkOrder(db.app, team.technician, id)).status).toBe("done");
    expect(await refusal(changeStatus(db.app, team.technician, id, "in_progress"))).toBe("conflict");
    expect(await refusal(changeStatus(db.app, team.manager, id, "in_progress"))).toBe("allowed");
  });

  it("refuse a skipped step and a cancelled work order", async () => {
    const id = await createOrder(db.app, team.manager, { assigneeId: team.technician.userId });
    expect(await refusal(changeStatus(db.app, team.manager, id, "done"))).toBe("conflict");
    expect(await refusal(changeStatus(db.app, team.technician, id, "cancelled"))).toBe("conflict");
    await changeStatus(db.app, team.manager, id, "cancelled");
    expect(await refusal(changeStatus(db.app, team.manager, id, "open"))).toBe("conflict");
    expect(await refusal(assignWorkOrder(db.app, team.manager, id, null))).toBe("conflict");
  });

  it("need an assignee before work starts, and keep one after", async () => {
    const id = await createOrder(db.app, team.manager);
    expect(await refusal(changeStatus(db.app, team.manager, id, "in_progress"))).toBe("conflict");
    await assignWorkOrder(db.app, team.manager, id, team.technician.userId);
    await changeStatus(db.app, team.manager, id, "in_progress");
    expect(await refusal(assignWorkOrder(db.app, team.manager, id, null))).toBe("conflict");
  });

  it("reopen to in progress, or to open with nobody assigned if the assignee has left", async () => {
    const crew = await createTeam(db.app, "reopen");
    const id = await createOrder(db.app, crew.owner, { assigneeId: crew.technician.userId });
    for (const to of ["in_progress", "done"] as const) await changeStatus(db.app, crew.technician, id, to);
    expect(await changeStatus(db.app, crew.manager, id, "in_progress")).toBe("in_progress");
    await changeStatus(db.app, crew.manager, id, "done");
    await removeMember(db.app, crew.owner, crew.technician.userId);

    // The database refuses the plain way, whatever the service does.
    const plain = db.app.transaction(crew.manager, (tx) =>
      tx.execute(sql`UPDATE work_orders SET status = 'in_progress' WHERE id = ${id}`),
    );
    expect(await refusal(plain)).toBe("WD003");
    expect(await changeStatus(db.app, crew.manager, id, "in_progress")).toBe("open");
    expect(await getWorkOrder(db.app, crew.manager, id)).toMatchObject({ status: "open", assignee_id: null });
  });

  // On PGlite these run one after the other. server.test.ts makes them overlap.
  it("let only one of two requests for the same change win", async () => {
    const id = await createOrder(db.app, team.manager, { assigneeId: team.technician.userId });
    const outcomes = await Promise.all([
      refusal(changeStatus(db.app, team.technician, id, "in_progress")),
      refusal(changeStatus(db.app, team.manager, id, "in_progress")),
    ]);
    expect(outcomes.sort()).toEqual(["allowed", "conflict"]);
  });
});

describe("the list", () => {
  it("numbers per organization, without gaps, when created in parallel", async () => {
    const other = await createTeam(db.app, "numbers");
    await Promise.all(Array.from({ length: 8 }, () => createOrder(db.app, other.manager)));
    const { orders } = await listWorkOrders(db.app, other.owner, WorkOrderFilter.parse({}));
    expect(orders.map((order) => order.number)).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
  });

  it("filters by status, assignee and text, and pages by number", async () => {
    const crew = await createTeam(db.app, "filters");
    const list = async (query: Record<string, unknown>) =>
      (await listWorkOrders(db.app, crew.owner, WorkOrderFilter.parse(query))).orders.map((o) => o.title);

    await createOrder(db.app, crew.owner, { title: "Leaky tap", location: "Dock 5" });
    await createOrder(db.app, crew.owner, { title: "100% humidity", assigneeId: crew.technician.userId });
    const old = await createOrder(db.app, crew.owner, { title: "Old job" });
    await changeStatus(db.app, crew.owner, old, "cancelled");

    expect(await list({})).toEqual(["100% humidity", "Leaky tap"]);
    expect(await list({ status: "cancelled" })).toEqual(["Old job"]);
    expect(await list({ status: "nonsense" })).toEqual(["100% humidity", "Leaky tap"]);
    expect(await list({ assignee: "none" })).toEqual(["Leaky tap"]);
    expect(await list({ assignee: crew.technician.userId })).toEqual(["100% humidity"]);
    expect(await list({ q: "dock" })).toEqual(["Leaky tap"]);
    expect(await list({ q: "%" })).toEqual(["100% humidity"]);
    expect(await list({ q: "' OR true --" })).toEqual([]);
    expect(await list({ status: "all", before: 2 })).toEqual(["Leaky tap"]);
  });

  it("marks unfinished work past its date as overdue", async () => {
    const crew = await createTeam(db.app, "dates");
    await createOrder(db.app, crew.owner, { title: "late", dueOn: "2020-01-31" });
    await createOrder(db.app, crew.owner, { title: "later", dueOn: "2999-01-31" });
    const { orders } = await listWorkOrders(db.app, crew.owner, WorkOrderFilter.parse({}));
    expect(orders.map((o) => [o.due_on, o.overdue])).toEqual([
      ["2999-01-31", false],
      ["2020-01-31", true],
    ]);
  });
});
