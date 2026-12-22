import { mkdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import type { Database } from "./database";
import { migrate } from "./migrate";
import { adminConnection, wrapPGlite } from "./pglite";
import { seed } from "./seed";

/** Opens the zero-setup development database, creating and seeding it if new. */
export async function openLocalDatabase(location: string): Promise<Database> {
  if (!location.startsWith("memory://")) await mkdir(location, { recursive: true });
  const pglite = await PGlite.create(location);
  const admin = adminConnection(pglite);
  await migrate(admin);
  const database = wrapPGlite(pglite);
  const [row] = (await admin.query("SELECT count(*)::int AS users FROM workdesk.users", [])) as {
    users: number;
  }[];
  if (row?.users === 0) await seed(database);
  return database;
}
