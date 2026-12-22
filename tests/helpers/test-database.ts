import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import type { Database } from "@/server/db/database";
import { migrate, type AdminConnection } from "@/server/db/migrate";
import { adminConnection, wrapPGlite } from "@/server/db/pglite";
import { connectPostgres } from "@/server/db/postgres";

/** `app` is what the web app gets. `admin` is for arranging and inspecting. */
export type TestDatabase = {
  app: Database;
  admin: AdminConnection;
  /** Only on a real server: how to open more connections to the same database. */
  urls?: { app: string; admin: string };
  close(): Promise<void>;
};

/** Embedded Postgres has a single connection, so nothing can race there. */
export const onServer = !!process.env.TEST_DATABASE_URL;

/**
 * A new, migrated, empty database. Embedded by default; on a real server when
 * TEST_DATABASE_URL is set, where the app logs in as workdesk_app for real.
 */
export async function openTestDatabase(): Promise<TestDatabase> {
  const url = process.env.TEST_DATABASE_URL;
  return url ? openOnServer(url) : openEmbedded();
}

async function openEmbedded(): Promise<TestDatabase> {
  const pglite = await PGlite.create();
  const admin = adminConnection(pglite);
  await migrate(admin);
  return { app: wrapPGlite(pglite), admin, close: () => pglite.close() };
}

async function openOnServer(adminUrl: string): Promise<TestDatabase> {
  const name = `workdesk_test_${randomBytes(6).toString("hex")}`;
  const server = new pg.Client({ connectionString: adminUrl });
  await server.connect();
  await server.query(`CREATE DATABASE ${name}`);

  const client = new pg.Client({ connectionString: withDatabase(adminUrl, name) });
  await client.connect();
  const admin: AdminConnection = {
    run: async (text) => void (await client.query(text)),
    query: async (text, values) => (await client.query(text, values)).rows,
  };
  await migrate(admin);

  const password = randomBytes(16).toString("hex");
  await client.query(`ALTER ROLE workdesk_app LOGIN PASSWORD '${password}'`);
  const appUrl = new URL(withDatabase(adminUrl, name));
  appUrl.username = "workdesk_app";
  appUrl.password = password;
  const app = await connectPostgres(appUrl.href);

  return {
    app,
    admin,
    urls: { app: appUrl.href, admin: withDatabase(adminUrl, name) },
    async close() {
      await app.close();
      await client.end();
      await server.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await server.end();
    },
  };
}

function withDatabase(url: string, name: string): string {
  const copy = new URL(url);
  copy.pathname = `/${name}`;
  return copy.href;
}
