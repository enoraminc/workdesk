import { createHash } from "node:crypto";
import { z } from "zod";
import { AppError } from "../errors";
import type { Database } from "../db/database";
import { sql } from "../db/sql";

export type Limit = { name: string; attempts: number; minutes: number };

const Counter = z.object({ attempts: z.number(), wait_seconds: z.number() });

/**
 * Counts one attempt, and throws once there have been too many.
 *
 * The attempt is counted before the password is checked and in its own
 * transaction. A burst of parallel guesses is therefore limited too, and a
 * failed sign-in cannot roll its own count back.
 */
export async function countAttempt(db: Database, limit: Limit, subject: string): Promise<void> {
  const counter = await db.transaction({}, (tx) =>
    tx.maybeRow(
      Counter,
      sql`INSERT INTO rate_limits AS r (key, attempts, expires_at)
          VALUES (${keyFor(limit, subject)}, 1, now() + make_interval(mins => ${limit.minutes}::int))
          ON CONFLICT (key) DO UPDATE SET
            attempts = CASE WHEN r.expires_at <= now() THEN 1 ELSE r.attempts + 1 END,
            expires_at = CASE WHEN r.expires_at <= now() THEN excluded.expires_at ELSE r.expires_at END
          RETURNING attempts, ceil(extract(epoch FROM expires_at - now()))::int AS wait_seconds`,
    ),
  );
  if (counter && counter.attempts > limit.attempts) {
    const minutes = Math.max(1, Math.ceil(counter.wait_seconds / 60));
    throw new AppError(
      "rate_limited",
      `Too many attempts. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
    );
  }
}

/** Forgets past attempts after a success, and tidies up expired counters. */
export async function clearAttempts(db: Database, limit: Limit, subject: string): Promise<void> {
  await db.transaction({}, async (tx) => {
    await tx.execute(sql`DELETE FROM rate_limits WHERE key = ${keyFor(limit, subject)}`);
    await tx.execute(
      sql`DELETE FROM rate_limits WHERE key IN (
            SELECT key FROM rate_limits WHERE expires_at <= now() LIMIT 100 FOR UPDATE SKIP LOCKED)`,
    );
  });
}

function keyFor(limit: Limit, subject: string): string {
  return createHash("sha256").update(`${limit.name}:${subject}`).digest("hex");
}
