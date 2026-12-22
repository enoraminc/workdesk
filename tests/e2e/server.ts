import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { migrate } from "@/server/db/migrate";
import { connectPostgres } from "@/server/db/postgres";
import { seed } from "@/server/db/seed";
import { E2E_DATABASE, urlFor } from "./database";

// Starts the production build on a real Postgres server for the browser tests:
// a new database, the demo data, and the app logging in as workdesk_app.
const port = process.argv[2] ?? "3100";

const server = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
await server.connect();
await server.query(`DROP DATABASE IF EXISTS ${E2E_DATABASE} WITH (FORCE)`);
await server.query(`CREATE DATABASE ${E2E_DATABASE}`);
await server.end();

const admin = new pg.Client({ connectionString: urlFor() });
await admin.connect();
await migrate({
  run: async (text) => void (await admin.query(text)),
  query: async (text, values) => (await admin.query(text, values)).rows,
});
const password = randomBytes(16).toString("hex");
await admin.query(`ALTER ROLE workdesk_app LOGIN PASSWORD '${password}'`);
await admin.end();

const appUrl = new URL(urlFor());
appUrl.username = "workdesk_app";
appUrl.password = password;
const database = await connectPostgres(appUrl.href);
await seed(database);
await database.close();

const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--port", port], {
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_ENV: "production",
    DATABASE_URL: appUrl.href,
    APP_ORIGIN: `http://localhost:${port}`,
    ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  },
});
app.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => app.kill());
