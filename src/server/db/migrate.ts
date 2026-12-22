import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/** An administrator's connection. The web app never holds one in production. */
export interface AdminConnection {
  /** Runs one or more statements without parameters. */
  run(text: string): Promise<void>;
  query(text: string, values: unknown[]): Promise<unknown[]>;
}

const LOCK = "hashtextextended('workdesk.migrate', 0)";

/** Applies pending migrations in order, each in its own transaction. */
export async function migrate(
  admin: AdminConnection,
  directory = path.join(process.cwd(), "db"),
): Promise<string[]> {
  const applied: string[] = [];
  await admin.run(`SELECT pg_advisory_lock(${LOCK})`);
  try {
    await admin.run(await readFile(path.join(directory, "bootstrap.sql"), "utf8"));
    await admin.run(`
      SET ROLE workdesk_owner;
      CREATE TABLE IF NOT EXISTS workdesk.schema_migrations (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
      RESET ROLE;`);

    const done = new Map(
      (
        (await admin.query("SELECT name, checksum FROM workdesk.schema_migrations", [])) as {
          name: string;
          checksum: string;
        }[]
      ).map((row) => [row.name, row.checksum]),
    );

    const folder = path.join(directory, "migrations");
    for (const name of (await readdir(folder)).filter((file) => file.endsWith(".sql")).sort()) {
      const text = (await readFile(path.join(folder, name), "utf8")).replaceAll("\r\n", "\n");
      const checksum = createHash("sha256").update(text).digest("hex");
      const previous = done.get(name);
      if (previous === checksum) continue;
      if (previous) {
        throw new Error(
          `${name} was edited after it was applied. Add a new migration, ` +
            "or run `npm run db:reset` if this is only your local database.",
        );
      }

      await admin.run("BEGIN");
      try {
        await admin.run("SET LOCAL ROLE workdesk_owner; SET LOCAL search_path = workdesk, pg_temp;");
        await admin.run(text);
        await admin.query(
          "INSERT INTO workdesk.schema_migrations (name, checksum) VALUES ($1, $2)",
          [name, checksum],
        );
        await admin.run("COMMIT");
      } catch (error) {
        await admin.run("ROLLBACK");
        throw new Error(`Migration ${name} failed`, { cause: error });
      }
      applied.push(name);
    }
  } finally {
    await admin.run(`SELECT pg_advisory_unlock(${LOCK})`);
  }
  return applied;
}
