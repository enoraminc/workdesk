import * as crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cancelTotpSetup,
  changePassword,
  confirmTotp,
  LIMITS,
  signIn,
  signUp,
  startTotp,
  totpState,
} from "@/server/auth/accounts";
import { createSession, findSession } from "@/server/auth/sessions";
import { stepAt, totpCode } from "@/server/auth/totp";
import { createUser, refusal } from "../helpers/fixtures";
import { openTestDatabase, type TestDatabase } from "../helpers/test-database";

// The promises that docs/security.md makes about accounts. Numbers are written
// out here on purpose: changing one in the code alone must fail.

// Lets a test count how often scrypt really runs.
vi.mock("node:crypto", async (original) => {
  const real = await original<typeof crypto>();
  return { ...real, scrypt: vi.fn(real.scrypt) };
});

const PASSWORD = "a long test passphrase";
const key = crypto.randomBytes(32);
let db: TestDatabase;
beforeAll(async () => {
  db = await openTestDatabase();
});
afterAll(() => db?.close());

/** Runs `work` while the next password check is busy hashing, as a parallel request would. */
function duringNextPasswordCheck(work: () => Promise<unknown>): void {
  const scrypt = vi.mocked(crypto.scrypt);
  const real = scrypt.getMockImplementation();
  if (!real) throw new Error("scrypt is not mocked");
  scrypt.mockImplementationOnce((...args) => {
    const done = args[4];
    work().then(
      () => real(...args),
      (error: Error) => done(error, Buffer.alloc(0)),
    );
  });
}

async function register(name: string) {
  const email = `${name}@example.com`;
  const { userId } = await signUp(db.app, { email, displayName: name, password: PASSWORD }, undefined);
  return { userId, email };
}

describe("the documented limits", () => {
  it("are what the code uses", () => {
    expect(LIMITS).toEqual({
      password: { name: "password", attempts: 10, minutes: 15 },
      code: { name: "code", attempts: 5, minutes: 15 },
      signInAddress: { name: "sign-in-address", attempts: 50, minutes: 15 },
      signUpAddress: { name: "sign-up-address", attempts: 10, minutes: 60 },
    });
  });

  it.each([
    ["active", 7 * 86_400],
    ["awaiting_code", 300],
  ] as const)("end a session in stage %s after %i seconds", async (stage, seconds) => {
    const user = await createUser(db.app);
    await createSession(db.app, user.id, stage);
    const [row] = await db.admin.query(
      "SELECT extract(epoch FROM expires_at - created_at)::int AS seconds FROM workdesk.sessions WHERE user_id = $1",
      [user.id],
    );
    expect(row).toEqual({ seconds });
  });

  it("hash passwords with N=2^15, r=8, p=3", async () => {
    const { userId } = await register("cost");
    const [row] = (await db.admin.query("SELECT password_hash FROM workdesk.credentials WHERE user_id = $1", [
      userId,
    ])) as { password_hash: string }[];
    expect(row?.password_hash.startsWith("scrypt$15$8$3$")).toBe(true);
  });

  it("stop the 51st sign-in from one network address, whoever it is for", async () => {
    const guess = (address: string, n: number) =>
      refusal(signIn(db.app, { email: `spray-${n}@example.com`, password: "x" }, address));
    await db.admin.query(
      "INSERT INTO workdesk.rate_limits (key, attempts, expires_at) VALUES ($1, 49, now() + interval '1 hour')",
      [crypto.createHash("sha256").update("sign-in-address:203.0.113.7").digest("hex")],
    );
    expect(await guess("203.0.113.7", 1)).toBe("unauthenticated");
    expect(await guess("203.0.113.7", 2)).toBe("rate_limited");
    expect(await guess("203.0.113.8", 3)).toBe("unauthenticated");
  });

  it("stop the 11th sign-up from one network address", async () => {
    const join = (n: number) =>
      refusal(signUp(db.app, { email: `bulk-${n}@example.com`, displayName: "x", password: PASSWORD }, "203.0.113.9"));
    for (let n = 0; n < 10; n++) expect(await join(n)).toBe("allowed");
    expect(await join(10)).toBe("rate_limited");
  });
});

describe("an unknown email", () => {
  it("costs one password hash, like a known one", async () => {
    const { email } = await register("known");
    const hashesFor = async (address: string) => {
      vi.mocked(crypto.scrypt).mockClear();
      await refusal(signIn(db.app, { email: address, password: "wrong" }, undefined));
      return vi.mocked(crypto.scrypt).mock.calls.length;
    };
    await hashesFor("warm-up@example.com"); // creates the decoy, as start-up does
    expect(await hashesFor(email)).toBe(1);
    expect(await hashesFor("unknown@example.com")).toBe(1);
  });
});

describe("changing the password", () => {
  it("needs the current one, and ends the other sessions", async () => {
    const { userId, email } = await register("changer");
    const newPassword = "another long passphrase";
    const session = async (password: string) => (await signIn(db.app, { email, password }, undefined)).token;
    const [here, elsewhere] = [await session(PASSWORD), await session(PASSWORD)];
    const change = (currentPassword: string) =>
      changePassword(db.app, { userId, email, sessionToken: here }, { currentPassword, newPassword });

    expect(await refusal(change("a guess"))).toBe("unauthenticated");
    await change(PASSWORD);
    expect(await findSession(db.app, here, "active")).toBeDefined();
    expect(await findSession(db.app, elsewhere, "active")).toBeUndefined();
    expect(await refusal(session(PASSWORD))).toBe("unauthenticated");
    expect(await refusal(session(newPassword))).toBe("allowed");
  });

  it("is refused when someone else changed it during the check", async () => {
    const { userId, email } = await register("contested");
    const [first, second] = ["the first new passphrase", "the second new passphrase"];
    const session = async (password: string) => (await signIn(db.app, { email, password }, undefined)).token;
    const [winner, loser] = [await session(PASSWORD), await session(PASSWORD)];
    const change = (sessionToken: string, newPassword: string) =>
      changePassword(db.app, { userId, email, sessionToken }, { currentPassword: PASSWORD, newPassword });

    duringNextPasswordCheck(() => change(winner, first));
    expect(await refusal(change(loser, second))).toBe("unauthenticated");
    expect(await findSession(db.app, winner, "active")).toBeDefined();
    expect(await findSession(db.app, loser, "active")).toBeUndefined();
    expect(await refusal(session(first))).toBe("allowed");
    expect(await refusal(session(second))).toBe("unauthenticated");
  });

  /** Starts a set-up and returns a way to finish it. */
  async function begin(name: string) {
    const user = await register(name);
    await startTotp(db.app, key, user, PASSWORD);
    const state = await totpState(db.app, key, user.userId);
    if (state.status !== "pending") throw new Error("the set-up did not start");
    const now = new Date();
    const code = totpCode(state.secret, stepAt(now));
    const confirm = () => confirmTotp(db.app, key, { userId: user.userId, sessionToken: "none", code }, now);
    const status = async () => (await totpState(db.app, key, user.userId)).status;
    return { user, confirm, status };
  }
  const input = { currentPassword: PASSWORD, newPassword: "another long passphrase" };

  it("forgets an unfinished two-factor set-up, which may be someone else's", async () => {
    const { user, confirm, status } = await begin("unfinished");
    const { token } = await signIn(db.app, { email: user.email, password: PASSWORD }, undefined);
    await changePassword(db.app, { ...user, sessionToken: token }, input);
    expect(await status()).toBe("off");
    expect(await refusal(confirm())).toBe("unauthenticated");
    expect(await findSession(db.app, token, "active")).toBeDefined();
    const again = await signIn(db.app, { email: user.email, password: input.newPassword }, undefined);
    expect(again.needsCode).toBe(false);
  });

  it("leaves two-factor on once it is confirmed", async () => {
    const { user, confirm, status } = await begin("finished");
    await confirm();
    await changePassword(db.app, { ...user, sessionToken: "none" }, input);
    expect(await status()).toBe("on");
  });
});

describe("setting up two-factor sign-in", () => {
  it("needs the password, counted against the same limit as sign-in", async () => {
    const user = await register("borrowed");
    const start = (password: string) => refusal(startTotp(db.app, key, user, password));
    for (let i = 0; i < 10; i++) expect(await start("a guess")).toBe("unauthenticated");
    expect(await start(PASSWORD)).toBe("rate_limited");
    expect((await totpState(db.app, key, user.userId)).status).toBe("off");
  });

  it("is refused when the password was changed during the check", async () => {
    const user = await register("outdated");
    const input = { currentPassword: PASSWORD, newPassword: "another long passphrase" };
    duringNextPasswordCheck(() => changePassword(db.app, { ...user, sessionToken: "none" }, input));
    expect(await refusal(startTotp(db.app, key, user, PASSWORD))).toBe("unauthenticated");
    expect((await totpState(db.app, key, user.userId)).status).toBe("off");
  });

  it("does not replace a secret that is already in use", async () => {
    const user = await register("protected");
    const secret = () =>
      db.admin.query("SELECT totp_secret FROM workdesk.credentials WHERE user_id = $1", [user.userId]);
    await startTotp(db.app, key, user, PASSWORD);
    await db.admin.query("UPDATE workdesk.credentials SET totp_confirmed_at = now() WHERE user_id = $1", [user.userId]);
    const before = await secret();
    expect(await refusal(startTotp(db.app, key, user, PASSWORD))).toBe("conflict");
    expect(await secret()).toEqual(before);
  });

  it("can be called off until it is confirmed, and not after", async () => {
    const user = await register("undecided");
    const status = async () => (await totpState(db.app, key, user.userId)).status;
    await startTotp(db.app, key, user, PASSWORD);
    await cancelTotpSetup(db.app, user.userId);
    expect(await status()).toBe("off");

    await startTotp(db.app, key, user, PASSWORD);
    await db.admin.query("UPDATE workdesk.credentials SET totp_confirmed_at = now() WHERE user_id = $1", [user.userId]);
    await cancelTotpSetup(db.app, user.userId);
    expect(await status()).toBe("on");
  });

  it("stores a secret that is useless in another user's row", async () => {
    const [from, to] = [await register("from"), await register("to")];
    await startTotp(db.app, key, from, PASSWORD);
    await db.admin.query(
      `UPDATE workdesk.credentials SET totp_secret =
         (SELECT totp_secret FROM workdesk.credentials WHERE user_id = $1) WHERE user_id = $2`,
      [from.userId, to.userId],
    );
    await expect(totpState(db.app, key, to.userId)).rejects.toThrow();
  });
});
