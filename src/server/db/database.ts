import type { z } from "zod";
import type { Sql } from "./sql";

/**
 * Who a transaction acts for. Row-level security policies read these values,
 * so leaving one out means seeing less, never more.
 */
export type Context = {
  userId?: string;
  orgId?: string;
  /** Sign-in and "add member": makes the one user with this email visible. */
  lookupEmail?: string;
  /** Makes the one session with this token hash visible. */
  sessionHash?: string;
};

export interface Transaction {
  /** Runs a query and checks every row against a schema. */
  rows<S extends z.ZodType>(schema: S, query: Sql): Promise<z.output<S>[]>;
  /** Like rows, for queries that return at most one. */
  maybeRow<S extends z.ZodType>(schema: S, query: Sql): Promise<z.output<S> | undefined>;
  /** Runs a statement and returns the number of rows it changed. */
  execute(query: Sql): Promise<number>;
}

/**
 * The only way for the app to reach the database. There is deliberately no
 * method that runs a query outside a transaction with a context.
 */
export interface Database {
  transaction<T>(context: Context, work: (tx: Transaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export type RawQuery = (
  text: string,
  values: unknown[],
) => Promise<{ rows: unknown[]; affected: number }>;

/** Shared by both drivers. Call directly after BEGIN. */
export async function openTransaction(query: RawQuery, context: Context): Promise<Transaction> {
  // The third argument, true, limits each setting to this transaction.
  await query(
    `SELECT set_config('search_path', 'workdesk, pg_temp', true),
            set_config('app.user_id', $1, true),
            set_config('app.org_id', $2, true),
            set_config('app.lookup_email', $3, true),
            set_config('app.session_hash', $4, true)`,
    [
      context.userId ?? "",
      context.orgId ?? "",
      context.lookupEmail ?? "",
      context.sessionHash ?? "",
    ],
  );

  const rows: Transaction["rows"] = async (schema, statement) => {
    const { text, values } = statement.compile();
    const result = await query(text, values);
    return result.rows.map((row) => schema.parse(row));
  };

  return {
    rows,
    async maybeRow(schema, statement) {
      const found = await rows(schema, statement);
      if (found.length > 1) throw new Error(`Expected at most one row, got ${found.length}`);
      return found[0];
    },
    async execute(statement) {
      const { text, values } = statement.compile();
      return (await query(text, values)).affected;
    },
  };
}
