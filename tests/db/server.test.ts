import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  changePassword,
  confirmTotp,
  signIn,
  signUp,
  startTotp,
  submitSignInCode,
  totpState,
} from "@/server/auth/accounts";
import type { Transaction } from "@/server/db/database";
import { connectPostgres, wrapPool } from "@/server/db/postgres";
import { sql } from "@/server/db/sql";
import { stepAt, totpCode } from "@/server/auth/totp";
import { changeMemberRole, listMembers, removeMember, addMember, type Actor } from "@/server/organizations";
import { assignWorkOrder, changeStatus, getWorkOrder } from "@/server/work-orders";
import { createOrder, createTeam, createUser, refusal } from "../helpers/fixtures";
import { onServer, openTestDatabase, type TestDatabase } from "../helpers/test-database";

// Things that only a real server can show, because they need more than one
// connection or a real login. CI runs them; without TEST_DATABASE_URL they are
// reported as skipped, not passed.

describe.skipIf(!onServer)("on a real server", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await openTestDatabase();
  });
  afterAll(() => db?.close());

  const urls = () => db.urls ?? { app: "", admin: "" };

  /** Waits until exactly this many app connections are blocked by a lock. */
  async function waitForBlocked(count: number): Promise<void> {
    for (let i = 0; i < 200; i++) {
      const [row] = (await db.admin.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND usename = 'workdesk_app' AND wait_event_type = 'Lock'`,
        [],
      )) as { n: number }[];
      if (row?.n === count) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Expected ${count} blocked connections`);
  }

  /**
   * Runs `first` and keeps its transaction open, starts `second`, waits until
   * the database makes it wait, then commits `first`. Returns how `second` ended.
   */
  async function overlap(
    actor: Actor,
    first: (tx: Transaction) => Promise<unknown>,
    second: () => Promise<unknown>,
  ): Promise<string> {
    let commit = () => {};
    const mayCommit = new Promise<void>((resolve) => (commit = resolve));
    let ready = () => {};
    const isReady = new Promise<void>((resolve) => (ready = resolve));
    const holding = db.app.transaction(actor, async (tx) => {
      await first(tx);
      ready();
      await mayCommit;
    });
    await Promise.race([isReady, holding]);
    const outcome = refusal(second());
    try {
      await waitForBlocked(1);
    } finally {
      commit();
      await holding;
    }
    return outcome;
  }

  const remove = (userId: string) => (tx: Transaction) =>
    tx.execute(sql`UPDATE memberships SET active = false WHERE user_id = ${userId} AND org_id = current_org_id()`);

  describe("a role that is lost while waiting", () => {
    it("no longer removes a member who has unfinished work", async () => {
      const team = await createTeam(db.app, "race-remove");
      const second = await createUser(db.app, "second-owner");
      await addMember(db.app, team.owner, { email: second.email, role: "owner" });
      await createOrder(db.app, team.owner, { assigneeId: team.technician.userId });
      const outcome = await overlap(team.owner, remove(second.id), () =>
        removeMember(db.app, { orgId: team.orgId, userId: second.id }, team.technician.userId),
      );
      expect(outcome).toBe("42501");
      expect((await listMembers(db.app, team.owner)).map((m) => m.id)).toContain(team.technician.userId);
    });

    it("no longer assigns work to someone who was removed as well", async () => {
      const team = await createTeam(db.app, "race-assign");
      const id = await createOrder(db.app, team.owner);
      const outcome = await overlap(
        team.owner,
        async (tx) => {
          await remove(team.technician.userId)(tx);
          await remove(team.manager.userId)(tx);
        },
        () => assignWorkOrder(db.app, team.manager, id, team.technician.userId),
      );
      expect(outcome).toBe("42501");
      expect((await getWorkOrder(db.app, team.owner, id)).assignee_id).toBeNull();
    });

    it("no longer changes the status of someone else's work order", async () => {
      const team = await createTeam(db.app, "race-status");
      const id = await createOrder(db.app, team.owner, { assigneeId: team.technician.userId });
      const outcome = await overlap(
        team.owner,
        (tx) => tx.execute(sql`UPDATE memberships SET role = 'technician' WHERE user_id = ${team.manager.userId}`),
        () => changeStatus(db.app, team.manager, id, "cancelled"),
      );
      expect(outcome).toBe("42501");
      expect((await getWorkOrder(db.app, team.owner, id)).status).toBe("open");
    });
  });

  it("two owners stepping down at once leave one", async () => {
    const team = await createTeam(db.app, "race-owners");
    const other = await createUser(db.app, "other-owner");
    await addMember(db.app, team.owner, { email: other.email, role: "owner" });
    const outcome = await overlap(
      team.owner,
      (tx) => tx.execute(sql`UPDATE memberships SET role = 'manager' WHERE user_id = ${team.owner.userId}`),
      () => changeMemberRole(db.app, { orgId: team.orgId, userId: other.id }, { userId: other.id, role: "manager" }),
    );
    expect(outcome).toBe("WD001");
  });

  describe("reopening while the assignee is leaving", () => {
    it("waits for the removal, then returns the order to open with nobody assigned", async () => {
      const team = await createTeam(db.app, "race-reopen");
      const id = await createOrder(db.app, team.owner, { assigneeId: team.technician.userId });
      for (const to of ["in_progress", "done"] as const) await changeStatus(db.app, team.technician, id, to);
      const outcome = await overlap(team.owner, remove(team.technician.userId), () =>
        changeStatus(db.app, team.manager, id, "in_progress"),
      );
      expect(outcome).toBe("allowed");
      expect(await getWorkOrder(db.app, team.owner, id)).toMatchObject({ status: "open", assignee_id: null });
    });

    it("refuses the removal if the reopening was first", async () => {
      const team = await createTeam(db.app, "race-reopen-first");
      const id = await createOrder(db.app, team.owner, { assigneeId: team.technician.userId });
      for (const to of ["in_progress", "done"] as const) await changeStatus(db.app, team.technician, id, to);
      const outcome = await overlap(
        team.manager,
        (tx) => tx.execute(sql`UPDATE work_orders SET status = 'in_progress' WHERE id = ${id}`),
        () => removeMember(db.app, team.owner, team.technician.userId),
      );
      expect(outcome).toBe("WD002");
    });
  });

  it("a second status change waits for the first and then judges the new status", async () => {
    const team = await createTeam(db.app, "race-double");
    const id = await createOrder(db.app, team.owner, { assigneeId: team.technician.userId });
    const outcome = await overlap(
      team.owner,
      (tx) => tx.execute(sql`UPDATE work_orders SET status = 'cancelled' WHERE id = ${id}`),
      () => changeStatus(db.app, team.manager, id, "in_progress"),
    );
    expect(outcome).toBe("conflict");
  });

  describe("signing in", () => {
    const key = randomBytes(32);
    const password = "a long test passphrase";

    async function enrolled(name: string) {
      const email = `${name}@example.com`;
      const { userId } = await signUp(db.app, { email, displayName: name, password }, undefined);
      await startTotp(db.app, key, { userId, email }, password);
      const state = await totpState(db.app, key, userId);
      if (state.status !== "pending") throw new Error("expected a pending set-up");
      return { email, userId, secret: state.secret };
    }

    /** Holds the user's credentials row, as another request changing it would. */
    async function holdingCredentials(userId: string, during: (holder: pg.Client) => Promise<void>) {
      const holder = new pg.Client({ connectionString: urls().admin });
      await holder.connect();
      try {
        await holder.query("BEGIN");
        await holder.query("SELECT FROM workdesk.credentials WHERE user_id = $1 FOR UPDATE", [userId]);
        await during(holder);
        await holder.query("COMMIT");
      } finally {
        await holder.end();
      }
    }

    it("accepts a code once, even when it is sent twice at the same time", async () => {
      const { email, userId, secret } = await enrolled("code-race");
      const now = new Date();
      const code = (step: number) => totpCode(secret, stepAt(now) + step);
      await confirmTotp(db.app, key, { userId, sessionToken: "none", code: code(0) }, now);
      const pending = await Promise.all([1, 2].map(() => signIn(db.app, { email, password }, undefined)));
      let outcomes: Promise<string>[] = [];
      await holdingCredentials(userId, async () => {
        outcomes = pending.map(({ token }) => refusal(submitSignInCode(db.app, key, token, code(1), now)));
        await waitForBlocked(2);
      });
      expect((await Promise.all(outcomes)).sort()).toEqual(["allowed", "unauthenticated"]);
    });

    it("is asked for when it was turned on during the password check", async () => {
      const { email, userId } = await enrolled("enable-race");
      let result: ReturnType<typeof signIn> | undefined;
      await holdingCredentials(userId, async (holder) => {
        result = signIn(db.app, { email, password }, undefined);
        await waitForBlocked(1);
        await holder.query("UPDATE workdesk.credentials SET totp_confirmed_at = now() WHERE user_id = $1", [userId]);
      });
      expect((await result)?.needsCode).toBe(true);
    });

    it("is refused when the secret was replaced while the code was checked", async () => {
      const { userId, secret } = await enrolled("secret-race");
      const now = new Date();
      let outcome: Promise<string> | undefined;
      await holdingCredentials(userId, async (holder) => {
        const code = totpCode(secret, stepAt(now));
        outcome = refusal(confirmTotp(db.app, key, { userId, sessionToken: "none", code }, now));
        await waitForBlocked(1);
        await holder.query("UPDATE workdesk.credentials SET totp_secret = 'another' WHERE user_id = $1", [userId]);
      });
      expect(await outcome).toBe("unauthenticated");
    });

    it("does not save a sign-in whose password was changed during the check", async () => {
      const { email, userId } = await enrolled("password-race");
      let outcome: Promise<string> | undefined;
      await holdingCredentials(userId, async (holder) => {
        outcome = refusal(signIn(db.app, { email, password }, undefined));
        await waitForBlocked(1);
        await holder.query("UPDATE workdesk.credentials SET password_hash = 'changed' WHERE user_id = $1", [userId]);
      });
      expect(await outcome).toBe("unauthenticated");
    });

    it("is refused at the code when the password was changed during the check", async () => {
      const { email, userId, secret } = await enrolled("code-password-race");
      const now = new Date();
      const code = (step: number) => totpCode(secret, stepAt(now) + step);
      await confirmTotp(db.app, key, { userId, sessionToken: "none", code: code(0) }, now);
      const { token } = await signIn(db.app, { email, password }, undefined);
      let outcome: Promise<string> | undefined;
      await holdingCredentials(userId, async (holder) => {
        outcome = refusal(submitSignInCode(db.app, key, token, code(1), now));
        await waitForBlocked(1);
        await holder.query("UPDATE workdesk.credentials SET password_hash = 'changed' WHERE user_id = $1", [userId]);
        await holder.query("DELETE FROM workdesk.sessions WHERE user_id = $1", [userId]);
      });
      expect(await outcome).toBe("unauthenticated");
      expect(await db.admin.query("SELECT FROM workdesk.sessions WHERE user_id = $1", [userId])).toEqual([]);
    });

    it("works with one new password after two changes at the same time", async () => {
      const { email, userId } = await enrolled("change-race");
      const attempts = ["the first new passphrase", "the second new passphrase"];
      let outcomes: Promise<string>[] = [];
      await holdingCredentials(userId, async () => {
        outcomes = attempts.map((newPassword) =>
          refusal(
            changePassword(db.app, { userId, email, sessionToken: "none" }, { currentPassword: password, newPassword }),
          ),
        );
        await waitForBlocked(2);
      });
      const changed = await Promise.all(outcomes);
      expect(changed.toSorted()).toEqual(["allowed", "unauthenticated"]);
      const signedIn = [];
      for (const attempt of attempts) {
        signedIn.push(await refusal(signIn(db.app, { email, password: attempt }, undefined)));
      }
      expect(signedIn).toEqual(changed);
    });

    it("is not turned on by a set-up that was open when the password changed", async () => {
      const { email, userId, secret } = await enrolled("unfinished-race");
      const now = new Date();
      const input = { currentPassword: password, newPassword: "another long passphrase" };
      let outcomes: Promise<string>[] = [];
      await holdingCredentials(userId, async () => {
        outcomes = [refusal(changePassword(db.app, { userId, email, sessionToken: "none" }, input))];
        await waitForBlocked(1);
        // Has read the secret already, and waits behind the password change.
        const code = totpCode(secret, stepAt(now));
        outcomes.push(refusal(confirmTotp(db.app, key, { userId, sessionToken: "none", code }, now)));
        await waitForBlocked(2);
      });
      expect(await Promise.all(outcomes)).toEqual(["allowed", "unauthenticated"]);
      expect(await totpState(db.app, key, userId)).toEqual({ status: "off" });
    });

    it("keeps the old secret when the password was changed while a new set-up was starting", async () => {
      const { email, userId, secret } = await enrolled("set-up-race");
      let outcome: Promise<string> | undefined;
      await holdingCredentials(userId, async (holder) => {
        outcome = refusal(startTotp(db.app, key, { userId, email }, password));
        await waitForBlocked(1);
        await holder.query("UPDATE workdesk.credentials SET password_hash = 'changed' WHERE user_id = $1", [userId]);
      });
      expect(await outcome).toBe("unauthenticated");
      expect(await totpState(db.app, key, userId)).toEqual({ status: "pending", secret });
    });
  });

  it("no setting is left on a pooled connection after commit or rollback", async () => {
    const pool = new pg.Pool({ connectionString: urls().app, max: 1 });
    const app = wrapPool(pool);
    const left = async () =>
      (
        await pool.query<{ user_id: string; pid: number }>(
          "SELECT coalesce(current_setting('app.user_id', true), '') AS user_id, pg_backend_pid() AS pid",
        )
      ).rows[0];
    try {
      const { pid } = (await left()) ?? {};
      const context = { userId: "00000000-0000-4000-8000-000000000001" };
      await app.transaction(context, (tx) => tx.execute(sql`SELECT 1`));
      expect(await left()).toEqual({ user_id: "", pid });
      await expect(app.transaction(context, (tx) => tx.execute(sql`SELECT 1 / 0`))).rejects.toThrow("zero");
      expect(await left()).toEqual({ user_id: "", pid });
    } finally {
      await app.close();
    }
  });

  describe("a database role that could skip the policies", () => {
    const connect = async (url: string) => {
      const database = await connectPostgres(url);
      await database.close();
    };

    it("is refused when it is an administrator", async () => {
      await expect(connect(urls().admin)).rejects.toThrow("can bypass row-level security");
    });

    it.each([
      ["has BYPASSRLS", "LOGIN BYPASSRLS PASSWORD 'throwaway'"],
      ["belongs to the table owner", "LOGIN PASSWORD 'throwaway' IN ROLE workdesk_owner"],
    ])("is refused when it %s", async (_, options) => {
      const role = `workdesk_test_${randomBytes(4).toString("hex")}`;
      await db.admin.run(`CREATE ROLE ${role} ${options}`);
      try {
        const url = new URL(urls().admin);
        url.username = role;
        url.password = "throwaway";
        await expect(connect(url.href)).rejects.toThrow(`"${role}" can bypass row-level security`);
      } finally {
        await db.admin.run(`DROP ROLE ${role}`);
      }
    });
  });
});
