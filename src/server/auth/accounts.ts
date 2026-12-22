import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Database, Transaction } from "../db/database";
import { sql } from "../db/sql";
import { AppError, databaseErrorCode } from "../errors";
import { hashPassword, verifyAgainstNothing, verifyPassword } from "./password";
import { clearAttempts, countAttempt, type Limit } from "./rate-limit";
import { seal, unseal } from "./secret-box";
import { deleteOtherSessions, findSession, insertSession } from "./sessions";
import { generateTotpSecret, matchTotp } from "./totp";

export const LIMITS = {
  password: { name: "password", attempts: 10, minutes: 15 },
  code: { name: "code", attempts: 5, minutes: 15 },
  signInAddress: { name: "sign-in-address", attempts: 50, minutes: 15 },
  signUpAddress: { name: "sign-up-address", attempts: 10, minutes: 60 },
} satisfies Record<string, Limit>;

/** The caller's network address, when a trusted proxy reports one. */
type Address = string | undefined;

export async function signUp(
  db: Database,
  input: { email: string; displayName: string; password: string },
  address: Address,
): Promise<{ userId: string }> {
  if (address) await countAttempt(db, LIMITS.signUpAddress, address);
  const passwordHash = await hashPassword(input.password);
  const userId = randomUUID();
  try {
    await db.transaction({ userId }, async (tx) => {
      await tx.execute(
        sql`INSERT INTO users (id, email, display_name)
            VALUES (${userId}, ${input.email}, ${input.displayName})`,
      );
      await tx.execute(
        sql`INSERT INTO credentials (user_id, password_hash) VALUES (${userId}, ${passwordHash})`,
      );
    });
  } catch (error) {
    if (databaseErrorCode(error) === "23505") {
      throw new AppError("conflict", "An account with this email already exists. Sign in instead.");
    }
    throw error;
  }
  return { userId };
}

export type SignInResult = { token: string; needsCode: boolean };

export async function signIn(
  db: Database,
  input: { email: string; password: string },
  address: Address,
): Promise<SignInResult> {
  if (address) await countAttempt(db, LIMITS.signInAddress, address);
  await countAttempt(db, LIMITS.password, input.email);

  const user = await db.transaction({ lookupEmail: input.email }, (tx) =>
    tx.maybeRow(z.object({ id: z.uuid() }), sql`SELECT id FROM users WHERE email = ${input.email}`),
  );
  const credentials = user && (await db.transaction({ userId: user.id }, (tx) => readCredentials(tx, user.id)));

  const correct = credentials
    ? await verifyPassword(input.password, credentials.password_hash)
    : await verifyAgainstNothing(input.password);
  if (!user || !credentials || !correct) {
    throw new AppError("unauthenticated", "Email or password is incorrect.");
  }

  // Checking the password took a while. Two-factor may have been turned on, or
  // the password changed, since the credentials were read. Look again, and hold
  // the row until the session exists, so that such a change either comes first
  // and is seen here, or comes later and ends this session.
  const result = await db.transaction({ userId: user.id }, async (tx) => {
    const current = await readCredentials(tx, user.id, { lock: true });
    if (current?.password_hash !== credentials.password_hash) return undefined;
    const needsCode = current.totp_confirmed_at !== null;
    return { token: await insertSession(tx, user.id, needsCode ? "awaiting_code" : "active"), needsCode };
  });
  if (!result) throw new AppError("unauthenticated", "Email or password is incorrect.");
  await clearAttempts(db, LIMITS.password, input.email);
  return result;
}

type SignedIn = { userId: string; email: string; sessionToken: string };

/** Ends every other session: whoever knew the old password is out. */
export async function changePassword(
  db: Database,
  { userId, email, sessionToken }: SignedIn,
  input: { currentPassword: string; newPassword: string },
): Promise<void> {
  await checkPassword(db, { userId, email }, input.currentPassword);
  const passwordHash = await hashPassword(input.newPassword);
  await db.transaction({ userId }, async (tx) => {
    await tx.execute(sql`UPDATE credentials SET password_hash = ${passwordHash} WHERE user_id = ${userId}`);
    await deleteOtherSessions(tx, userId, sessionToken);
  });
}

/** For someone who is signed in already. Shares its limit with sign-in. */
async function checkPassword(
  db: Database,
  { userId, email }: { userId: string; email: string },
  password: string,
): Promise<void> {
  await countAttempt(db, LIMITS.password, email);
  const row = await db.transaction({ userId }, (tx) => readCredentials(tx, userId));
  if (!row || !(await verifyPassword(password, row.password_hash))) {
    throw new AppError("unauthenticated", "Your current password is incorrect.");
  }
  await clearAttempts(db, LIMITS.password, email);
}

/** The second step. Swaps the awaiting_code session for a new, active one. */
export async function submitSignInCode(
  db: Database,
  encryptionKey: Buffer,
  pendingToken: string,
  code: string,
  now = new Date(),
): Promise<string> {
  const user = await findSession(db, pendingToken, "awaiting_code");
  if (!user) throw new AppError("unauthenticated", "That took too long. Sign in again.");
  let token = "";
  await redeemCode(db, encryptionKey, user.id, code, now, async (tx) => {
    token = await insertSession(tx, user.id, "active");
    await tx.execute(sql`DELETE FROM sessions WHERE user_id = ${user.id} AND stage = 'awaiting_code'`);
  });
  return token;
}

export type TotpState = { status: "off" } | { status: "pending"; secret: Buffer } | { status: "on" };

export async function totpState(db: Database, encryptionKey: Buffer, userId: string): Promise<TotpState> {
  const row = await db.transaction({ userId }, (tx) => readCredentials(tx, userId));
  if (row?.totp_confirmed_at) return { status: "on" };
  if (row?.totp_secret) {
    return { status: "pending", secret: unseal(encryptionKey, row.totp_secret, userId) };
  }
  return { status: "off" };
}

/**
 * Asks for the password, because turning this on locks out everyone who does
 * not have the new secret. A borrowed session must not be enough for that.
 */
export async function startTotp(
  db: Database,
  encryptionKey: Buffer,
  { userId, email }: { userId: string; email: string },
  password: string,
): Promise<void> {
  await checkPassword(db, { userId, email }, password);
  const sealed = seal(encryptionKey, generateTotpSecret(), userId);
  const changed = await db.transaction({ userId }, (tx) =>
    tx.execute(
      sql`UPDATE credentials SET totp_secret = ${sealed}
          WHERE user_id = ${userId} AND totp_confirmed_at IS NULL`,
    ),
  );
  if (changed === 0) throw new AppError("conflict", "Two-factor sign-in is already on.");
}

/** Forgets an unfinished set-up. Does nothing once two-factor is on. */
export async function cancelTotpSetup(db: Database, userId: string): Promise<void> {
  await db.transaction({ userId }, (tx) =>
    tx.execute(
      sql`UPDATE credentials SET totp_secret = NULL WHERE user_id = ${userId} AND totp_confirmed_at IS NULL`,
    ),
  );
}

/** Turns two-factor on once the user proves their app shows the right code. */
export async function confirmTotp(
  db: Database,
  encryptionKey: Buffer,
  { userId, sessionToken, code }: { userId: string; sessionToken: string; code: string },
  now = new Date(),
): Promise<void> {
  await redeemCode(db, encryptionKey, userId, code, now, async (tx) => {
    await tx.execute(sql`UPDATE credentials SET totp_confirmed_at = now() WHERE user_id = ${userId}`);
    // Those sessions were opened with a password alone.
    await deleteOtherSessions(tx, userId, sessionToken);
  });
}

export async function disableTotp(
  db: Database,
  encryptionKey: Buffer,
  { userId, code }: { userId: string; code: string },
  now = new Date(),
): Promise<void> {
  await redeemCode(db, encryptionKey, userId, code, now, (tx) =>
    tx.execute(
      sql`UPDATE credentials SET totp_secret = NULL, totp_confirmed_at = NULL WHERE user_id = ${userId}`,
    ),
  );
}

/**
 * Checks a code and marks its time step as used, or throws. `then` runs in the
 * same transaction, so it applies to the very secret the code was checked with.
 */
async function redeemCode(
  db: Database,
  encryptionKey: Buffer,
  userId: string,
  code: string,
  now: Date,
  then?: (tx: Transaction) => Promise<unknown>,
): Promise<void> {
  await countAttempt(db, LIMITS.code, userId);
  const accepted = await db.transaction({ userId }, async (tx) => {
    const row = await readCredentials(tx, userId);
    if (!row?.totp_secret) return false;
    const step = matchTotp(unseal(encryptionKey, row.totp_secret, userId), code, {
      now,
      lastUsedStep: row.totp_last_used_step,
    });
    if (step === undefined) return false;
    // The conditions repeat the check, so two requests racing with the same
    // code cannot both win, and neither can a request that replaces the secret.
    const changed = await tx.execute(
      sql`UPDATE credentials SET totp_last_used_step = ${step}
          WHERE user_id = ${userId} AND totp_last_used_step < ${step}
            AND totp_secret = ${row.totp_secret}`,
    );
    if (changed !== 1) return false;
    await then?.(tx);
    return true;
  });
  if (!accepted) throw new AppError("unauthenticated", "That code is not valid. Try the next one.");
  await clearAttempts(db, LIMITS.code, userId);
}

const Credentials = z.object({
  password_hash: z.string(),
  totp_secret: z.string().nullable(),
  totp_confirmed_at: z.date().nullable(),
  totp_last_used_step: z.coerce.number(),
});

function readCredentials(tx: Transaction, userId: string, { lock = false } = {}) {
  return tx.maybeRow(
    Credentials,
    sql`SELECT password_hash, totp_secret, totp_confirmed_at, totp_last_used_step
        FROM credentials WHERE user_id = ${userId} ${lock ? sql`FOR UPDATE` : sql``}`,
  );
}
