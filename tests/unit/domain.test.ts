import { describe, expect, it } from "vitest";
import { SignUpInput, WorkOrderInput } from "@/domain/input";
import { STATUSES, transitionsFrom } from "@/domain/status";
import { sql } from "@/server/db/sql";

describe("the status machine", () => {
  const map = (role: "manager" | "technician") =>
    Object.fromEntries(STATUSES.map((from) => [from, transitionsFrom(from, role).map((t) => t.to)]));

  it("allows managers exactly these changes", () => {
    expect(map("manager")).toEqual({
      open: ["in_progress", "cancelled"],
      in_progress: ["done", "on_hold", "cancelled"],
      on_hold: ["in_progress", "cancelled"],
      done: ["in_progress"],
      cancelled: [],
    });
  });

  it("does not let technicians cancel or reopen", () => {
    expect(map("technician")).toEqual({
      open: ["in_progress"],
      in_progress: ["done", "on_hold"],
      on_hold: ["in_progress"],
      done: [],
      cancelled: [],
    });
  });
});

describe("input", () => {
  it("treats empty form fields as not chosen", () => {
    expect(WorkOrderInput.parse({ title: "  Fix it ", priority: "low", dueOn: "", assigneeId: "" })).toEqual({
      title: "Fix it",
      description: "",
      location: "",
      priority: "low",
      dueOn: null,
      assigneeId: null,
    });
  });

  it("refuses impossible dates and unknown priorities", () => {
    const base = { title: "x", priority: "low" };
    expect(WorkOrderInput.safeParse({ ...base, dueOn: "2030-02-30" }).success).toBe(false);
    expect(WorkOrderInput.safeParse({ ...base, priority: "extreme" }).success).toBe(false);
  });

  it("stores emails in lower case and wants a long password", () => {
    const base = { displayName: "A", email: " Ada@Example.com ", password: "long enough 12" };
    expect(SignUpInput.parse(base).email).toBe("ada@example.com");
    expect(SignUpInput.safeParse({ ...base, password: "short" }).success).toBe(false);
  });
});

describe("sql", () => {
  it("numbers parameters across nested parts and never inlines a value", () => {
    const filter = sql`b = ${"'; DROP TABLE users; --"}`;
    expect(sql`SELECT ${1} WHERE ${filter} AND c = ${3}`.compile()).toEqual({
      text: "SELECT $1 WHERE b = $2 AND c = $3",
      values: [1, "'; DROP TABLE users; --", 3],
    });
  });
});
