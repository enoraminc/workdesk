import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  changePassword,
  confirmTotp,
  disableTotp,
  LIMITS,
  signIn,
  signUp,
  startTotp,
  submitSignInCode,
  totpState,
} from "@/server/auth/accounts";
import type { Database } from "@/server/db/database";
import { countAttempt } from "@/server/auth/rate-limit";
import { createSession, endOtherSessions, endSession, findSession } from "@/server/auth/sessions";
import { stepAt, totpCode } from "@/server/auth/totp";
import { createUser, refusal } from "../helpers/fixtures";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";

const PASSWORD = "a long test passphrase";
const key = randomBytes(32);
let db: TestDatabase;
beforeAll(async () => {
  db = await openTestDatabase();
});
afterAll(() => db?.close());

async function register(name: string) {
  const email = `${name}@example.com`;
  const { userId } = await signUp(db.app, { email, displayName: name, password: PASSWORD }, undefined);
  return { userId, email };
}

async function pendingSecret(userId: string): Promise<Buffer> {
  const state = await totpState(db.app, key, userId);
  if (state.status !== "pending") throw new Error(`expected enrolment to be pending, not ${state.status}`);
  return state.secret;
}

describe("sign-up and sign-in", () => {
  it("opens a session for the right password only", async () => {
    const { userId, email } = await register("ada");
    const { token, needsCode } = await signIn(db.app, { email, password: PASSWORD }, undefined);
    expect(needsCode).toBe(false);
    expect((await findSession(db.app, token, "active"))?.id).toBe(userId);

    const attempt = (input: { email: string; password: string }) => signIn(db.app, input, undefined);
    const message = "Email or password is incorrect.";
    await expect(attempt({ email, password: "not the password" })).rejects.toThrow(message);
    await expect(attempt({ email: "nobody@example.com", password: PASSWORD })).rejects.toThrow(message);
  });

  it("refuses a second account with the same email", async () => {
    await register("twice");
    expect(await refusal(register("twice"))).toBe("conflict");
  });

  it("stores neither the password nor the session token", async () => {
    const { userId, email } = await register("stored");
    const { token } = await signIn(db.app, { email, password: PASSWORD }, undefined);
    const stored = JSON.stringify([
      await db.admin.query("SELECT * FROM workdesk.credentials WHERE user_id = $1", [userId]),
      await db.admin.query("SELECT * FROM workdesk.sessions WHERE user_id = $1", [userId]),
    ]);
    expect(stored).toContain("scrypt$");
    expect(stored).not.toContain(PASSWORD);
    expect(stored).not.toContain(token);
  });
});

describe("sessions", () => {
  const change = (userId: string, assignment: string) =>
    db.admin.query(`UPDATE workdesk.sessions SET ${assignment} WHERE user_id = $1`, [userId]);

  it("stop working at sign-out", async () => {
    const user = await createUser(db.app);
    const token = await createSession(db.app, user.id, "active");
    expect(await findSession(db.app, token, "active")).toBeDefined();
    await endSession(db.app, token);
    expect(await findSession(db.app, token, "active")).toBeUndefined();
  });

  it("stop working when they expire", async () => {
    const user = await createUser(db.app);
    const token = await createSession(db.app, user.id, "active");
    await change(user.id, "expires_at = now() - interval '1 second'");
    expect(await findSession(db.app, token, "active")).toBeUndefined();
  });

  it("stop working after a day without use, and stay alive with use", async () => {
    const user = await createUser(db.app);
    const token = await createSession(db.app, user.id, "active");
    for (let i = 0; i < 2; i++) {
      await change(user.id, "last_seen_at = last_seen_at - interval '23 hours'");
      expect(await findSession(db.app, token, "active")).toBeDefined();
    }
    await change(user.id, "last_seen_at = now() - interval '25 hours'");
    expect(await findSession(db.app, token, "active")).toBeUndefined();
  });

  it("can be ended everywhere else", async () => {
    const [user, bystander] = [await createUser(db.app), await createUser(db.app)];
    const here = await createSession(db.app, user.id, "active");
    const there = await createSession(db.app, user.id, "active");
    const theirs = await createSession(db.app, bystander.id, "active");
    expect(await endOtherSessions(db.app, user.id, here)).toBe(1);
    expect(await findSession(db.app, here, "active")).toBeDefined();
    expect(await findSession(db.app, there, "active")).toBeUndefined();
    expect(await findSession(db.app, theirs, "active")).toBeDefined();
  });

  it("do not accept a made-up token", async () => {
    expect(await findSession(db.app, "guess", "active")).toBeUndefined();
  });
});

describe("two-factor sign-in", () => {
  it("is asked for once confirmed, and takes each code once", async () => {
    const { userId, email } = await register("otto");
    const at = (step: number) => new Date(Date.UTC(2030, 0, 1) + step * 30_000);
    const passwordStep = () => signIn(db.app, { email, password: PASSWORD }, undefined);

    const here = await passwordStep();
    const elsewhere = await passwordStep();
    await startTotp(db.app, key, { userId, email }, PASSWORD);
    const secret = await pendingSecret(userId);
    const codeAt = (step: number) => totpCode(secret, stepAt(at(step)));

    // Not on until confirmed: half an enrolment must not lock anyone out.
    expect((await passwordStep()).needsCode).toBe(false);
    await confirmTotp(db.app, key, { userId, sessionToken: here.token, code: codeAt(0) }, at(0));
    expect(await findSession(db.app, here.token, "active")).toBeDefined();
    expect(await findSession(db.app, elsewhere.token, "active")).toBeUndefined();

    const pending = await passwordStep();
    expect(pending.needsCode).toBe(true);
    expect(await findSession(db.app, pending.token, "active")).toBeUndefined();

    const submit = (code: string, step: number) => submitSignInCode(db.app, key, pending.token, code, at(step));
    expect(await refusal(submit(codeAt(9), 1))).toBe("unauthenticated"); // wrong time
    expect(await refusal(submit(codeAt(0), 0))).toBe("unauthenticated"); // already used to confirm
    const token = await submit(codeAt(1), 1);
    expect((await findSession(db.app, token, "active"))?.id).toBe(userId);
    expect(await findSession(db.app, pending.token, "awaiting_code")).toBeUndefined();

    await disableTotp(db.app, key, { userId, code: codeAt(2) }, at(2));
    expect((await passwordStep()).needsCode).toBe(false);
  });

  it("is refused when the password was changed while the code was checked", async () => {
    const user = await register("overtaken");
    await startTotp(db.app, key, user, PASSWORD);
    const secret = await pendingSecret(user.userId);
    const now = new Date();
    const code = (step: number) => totpCode(secret, stepAt(now) + step);
    await confirmTotp(db.app, key, { userId: user.userId, sessionToken: "none", code: code(0) }, now);

    const newPassword = "another long passphrase";
    const pending = await signIn(db.app, { email: user.email, password: PASSWORD }, undefined);
    let renewed = "";
    // Changes the password, and signs in with the new one, after the pending
    // session was found and before the code is redeemed.
    const overtaken: Database = {
      ...db.app,
      async transaction(context, work) {
        if (!renewed && context.userId && !context.sessionHash) {
          renewed = "in progress";
          await changePassword(db.app, { ...user, sessionToken: "none" }, { currentPassword: PASSWORD, newPassword });
          renewed = (await signIn(db.app, { email: user.email, password: newPassword }, undefined)).token;
        }
        return db.app.transaction(context, work);
      },
    };
    expect(await refusal(submitSignInCode(overtaken, key, pending.token, code(1), now))).toBe("unauthenticated");
    expect(await db.admin.query("SELECT stage FROM workdesk.sessions WHERE user_id = $1", [user.userId])).toEqual([
      { stage: "awaiting_code" },
    ]);
    // The refusal used up neither the code nor the newer sign-in.
    expect(await refusal(submitSignInCode(db.app, key, renewed, code(1), now))).toBe("allowed");
  });

  it("stores the secret encrypted", async () => {
    const { userId, email } = await register("sealed");
    await startTotp(db.app, key, { userId, email }, PASSWORD);
    const secret = await pendingSecret(userId);
    const [row] = (await db.admin.query(
      "SELECT totp_secret FROM workdesk.credentials WHERE user_id = $1",
      [userId],
    )) as { totp_secret: string }[];
    expect(row?.totp_secret).toMatch(/^v1\./);
    for (const encoding of ["hex", "base64", "base64url"] as const) {
      expect(row?.totp_secret).not.toContain(secret.toString(encoding));
    }
  });

  it("limits guesses", async () => {
    const { userId, email } = await register("guessed");
    await startTotp(db.app, key, { userId, email }, PASSWORD);
    // Codes for a time long past are always wrong for the current one.
    const code = totpCode(await pendingSecret(userId), 1);
    const guess = () => refusal(disableTotp(db.app, key, { userId, code }));
    for (let i = 0; i < LIMITS.code.attempts; i++) expect(await guess()).toBe("unauthenticated");
    expect(await guess()).toBe("rate_limited");
  });
});

describe("rate limiting", () => {
  const limit = { name: "test", attempts: 3, minutes: 15 };
  const attempt = (subject: string) => refusal(countAttempt(db.app, limit, subject));

  it("counts parallel attempts, per subject", async () => {
    const outcomes = await Promise.all(Array.from({ length: 5 }, () => attempt("burst")));
    expect(outcomes.sort()).toEqual(["allowed", "allowed", "allowed", "rate_limited", "rate_limited"]);
    expect(await attempt("someone else")).toBe("allowed");
  });

  it("starts again when the window ends", async () => {
    for (let i = 0; i < 3; i++) await attempt("window");
    expect(await attempt("window")).toBe("rate_limited");
    await db.admin.run("UPDATE workdesk.rate_limits SET expires_at = now()");
    expect(await attempt("window")).toBe("allowed");
  });

  it("refuses even the right password after too many attempts, and resets on success", async () => {
    const { email } = await register("locked");
    const attemptSignIn = (password: string) => refusal(signIn(db.app, { email, password }, undefined));
    const useUp = async (count: number) => {
      for (let i = 0; i < count; i++) await countAttempt(db.app, LIMITS.password, email);
    };
    await useUp(LIMITS.password.attempts - 1);
    expect(await attemptSignIn(PASSWORD)).toBe("allowed");
    await useUp(LIMITS.password.attempts - 1);
    expect(await attemptSignIn("wrong password")).toBe("unauthenticated");
    expect(await attemptSignIn(PASSWORD)).toBe("rate_limited");
  });
});
