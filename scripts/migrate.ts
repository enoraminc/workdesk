import pg from "pg";
import { migrate } from "@/server/db/migrate";

// Run by an administrator or a deploy job, never by the web app.
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error("Set MIGRATION_DATABASE_URL to an administrator connection.");
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const applied = await migrate({
    run: async (text) => void (await client.query(text)),
    query: async (text, values) => (await client.query(text, values)).rows,
  });
  console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Already up to date.");
} finally {
  await client.end();
}
