import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Database, Transaction } from "../db/database";
import { sql } from "../db/sql";
import { AppError, databaseErrorCode } from "../errors";
import { hashPassword, verifyAgainstNothing, verifyPassword } from "./password";
import { clearAttempts, countAttempt, type Limit } from "./rate-limit";
import { seal, unseal } from "./secret-box";
import { createSession, endOtherSessions, endSession, findSession } from "./sessions";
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

  await clearAttempts(db, LIMITS.password, input.email);
  const needsCode = credentials.totp_confirmed_at !== null;
  const token = await createSession(db, user.id, needsCode ? "awaiting_code" : "active");
  return { token, needsCode };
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
  await redeemCode(db, encryptionKey, user.id, code, now);
  await endSession(db, pendingToken);
  return createSession(db, user.id, "active");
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

export async function startTotp(db: Database, encryptionKey: Buffer, userId: string): Promise<void> {
  const sealed = seal(encryptionKey, generateTotpSecret(), userId);
  const changed = await db.transaction({ userId }, (tx) =>
    tx.execute(
      sql`UPDATE credentials SET totp_secret = ${sealed}
          WHERE user_id = ${userId} AND totp_confirmed_at IS NULL`,
    ),
  );
  if (changed === 0) throw new AppError("conflict", "Two-factor sign-in is already on.");
}

/** Turns two-factor on once the user proves their app shows the right code. */
export async function confirmTotp(
  db: Database,
  encryptionKey: Buffer,
  { userId, sessionToken, code }: { userId: string; sessionToken: string; code: string },
  now = new Date(),
): Promise<void> {
  await redeemCode(db, encryptionKey, userId, code, now, (tx) =>
    tx.execute(sql`UPDATE credentials SET totp_confirmed_at = now() WHERE user_id = ${userId}`),
  );
  // Those sessions were opened with a password alone.
  await endOtherSessions(db, userId, sessionToken);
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

function readCredentials(tx: Transaction, userId: string) {
  return tx.maybeRow(
    Credentials,
    sql`SELECT password_hash, totp_secret, totp_confirmed_at, totp_last_used_step
        FROM credentials WHERE user_id = ${userId}`,
  );
}
