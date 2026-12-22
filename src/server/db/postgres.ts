import pg from "pg";
import { openTransaction, type Database, type RawQuery } from "./database";

/** A real Postgres server. The URL must log in as workdesk_app. */
export async function connectPostgres(connectionString: string): Promise<Database> {
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 10_000,
    idle_in_transaction_session_timeout: 15_000,
  });
  pool.on("error", (error) => console.error("Idle database connection failed:", error.message));

  try {
    await assertRoleIsConfined(pool);
  } catch (error) {
    await pool.end();
    throw error;
  }

  return wrapPool(pool);
}

export function wrapPool(pool: pg.Pool): Database {
  return {
    async transaction(context, work) {
      const client = await pool.connect();
      const query: RawQuery = async (text, values) => {
        const result = await client.query(text, values);
        return { rows: result.rows, affected: result.rowCount ?? 0 };
      };
      let broken: Error | undefined;
      try {
        await client.query("BEGIN");
        const result = await work(await openTransaction(query, context));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch((cause: Error) => (broken = cause));
        throw error;
      } finally {
        // A connection that could not roll back is closed, not reused.
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}

/**
 * Row-level security does nothing for a superuser or a BYPASSRLS role, and it
 * fails silently. Pointing DATABASE_URL at an administrator is an easy mistake,
 * so refuse to run rather than run without isolation.
 */
async function assertRoleIsConfined(pool: pg.Pool): Promise<void> {
  const { rows } = await pool.query<{ role: string; bypasses: boolean; owns: boolean }>(`
    SELECT current_user AS role,
           rolsuper OR rolbypassrls AS bypasses,
           pg_has_role(current_user, 'workdesk_owner', 'MEMBER') AS owns
    FROM pg_roles WHERE rolname = current_user`);
  const role = rows[0];
  if (!role || role.bypasses || role.owns) {
    throw new Error(
      `Refusing to start: database role "${role?.role}" can bypass row-level security. ` +
        "DATABASE_URL must log in as workdesk_app.",
    );
  }
}
