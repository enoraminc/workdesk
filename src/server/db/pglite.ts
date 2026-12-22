import type { PGlite } from "@electric-sql/pglite";
import { openTransaction, type Database } from "./database";
import type { AdminConnection } from "./migrate";

/**
 * Postgres compiled to WebAssembly, running inside this process. Used for tests
 * and for `npm run dev` without a database server.
 *
 * It has a single superuser connection, so each transaction first switches to
 * workdesk_app. From there policies apply as they do on a server; see
 * tests/db/isolation.test.ts. App code cannot switch back by accident, but a
 * SQL injection could, which is one reason this driver is refused in production.
 */
export function wrapPGlite(pglite: PGlite): Database {
  return {
    transaction: (context, work) =>
      pglite.transaction(async (connection) => {
        await connection.exec("SET LOCAL ROLE workdesk_app");
        const tx = await openTransaction(async (text, values) => {
          const result = await connection.query(text, values);
          return { rows: result.rows, affected: result.affectedRows ?? 0 };
        }, context);
        return work(tx);
      }),
    close: () => pglite.close(),
  };
}

export function adminConnection(pglite: PGlite): AdminConnection {
  return {
    run: async (text) => void (await pglite.exec(text)),
    query: async (text, values) => (await pglite.query(text, values)).rows,
  };
}
