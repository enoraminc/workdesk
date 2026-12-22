import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Database, Transaction } from "../db/database";
import { sql } from "../db/sql";

/**
 * awaiting_code: the password was right but a two-factor code is still needed.
 * Such a session proves nothing except which account the code is for.
 */
export type SessionStage = "awaiting_code" | "active";

export const LIFETIME_MINUTES: Record<SessionStage, number> = {
  awaiting_code: 5,
  active: 7 * 24 * 60,
};
export const IDLE_HOURS = 24;

const SessionUser = z.object({
  id: z.uuid(),
  email: z.string(),
  display_name: z.string(),
  idle_minutes: z.number(),
});

export type CurrentUser = { id: string; email: string; displayName: string };

/** Returns the token for the cookie. Only its hash is stored. */
export async function createSession(
  db: Database,
  userId: string,
  stage: SessionStage,
): Promise<string> {
  return db.transaction({ userId }, (tx) => insertSession(tx, userId, stage));
}

/** For callers that decide about the session in the same transaction. */
export async function insertSession(tx: Transaction, userId: string, stage: SessionStage): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await tx.execute(
    sql`DELETE FROM sessions WHERE user_id = ${userId}
        AND (expires_at <= now() OR last_seen_at <= now() - make_interval(hours => ${IDLE_HOURS}::int))`,
  );
  await tx.execute(
    sql`INSERT INTO sessions (token_hash, user_id, stage, expires_at)
        VALUES (${hashToken(token)}, ${userId}, ${stage},
                now() + make_interval(mins => ${LIFETIME_MINUTES[stage]}::int))`,
  );
  return token;
}

export async function findSession(
  db: Database,
  token: string,
  stage: SessionStage,
): Promise<CurrentUser | undefined> {
  const sessionHash = hashToken(token);
  const userId = await db.transaction({ sessionHash }, async (tx) => {
    const session = await tx.maybeRow(
      z.object({ user_id: z.uuid() }),
      sql`SELECT user_id FROM sessions
          WHERE token_hash = ${sessionHash} AND stage = ${stage}
            AND expires_at > now()
            AND last_seen_at > now() - make_interval(hours => ${IDLE_HOURS}::int)`,
    );
    return session?.user_id;
  });
  if (!userId) return undefined;

  return db.transaction({ userId, sessionHash }, async (tx) => {
    const user = await tx.maybeRow(
      SessionUser,
      sql`SELECT u.id, u.email, u.display_name,
                 floor(extract(epoch FROM now() - s.last_seen_at) / 60)::int AS idle_minutes
          FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ${sessionHash}`,
    );
    if (!user) return undefined;
    // Not on every request: that would turn each page view into a write.
    if (user.idle_minutes >= 5) {
      await tx.execute(sql`UPDATE sessions SET last_seen_at = now() WHERE token_hash = ${sessionHash}`);
    }
    return { id: user.id, email: user.email, displayName: user.display_name };
  });
}

/** Deletes the session, so that a copied cookie stops working too. */
export async function endSession(db: Database, token: string): Promise<void> {
  await db.transaction({ sessionHash: hashToken(token) }, (tx) => deleteSession(tx, token));
}

/** Returns 0 if the session was already gone. */
export function deleteSession(tx: Transaction, token: string): Promise<number> {
  return tx.execute(sql`DELETE FROM sessions WHERE token_hash = ${hashToken(token)}`);
}

export async function endOtherSessions(
  db: Database,
  userId: string,
  keepToken: string,
): Promise<number> {
  return db.transaction({ userId }, (tx) => deleteOtherSessions(tx, userId, keepToken));
}

export function deleteOtherSessions(tx: Transaction, userId: string, keepToken: string): Promise<number> {
  return tx.execute(
    sql`DELETE FROM sessions WHERE user_id = ${userId} AND token_hash <> ${hashToken(keepToken)}`,
  );
}

// A plain hash is enough: the token is 256 random bits, so there is nothing to
// guess. Slow hashing is for passwords.
function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
