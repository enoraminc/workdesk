import { connectPostgres } from "@/server/db/postgres";
import { seed } from "@/server/db/seed";

// The local database seeds itself. This is for trying the demo on a server.
if (process.env.NODE_ENV === "production") {
  console.error("Refusing to create demo accounts with a public password in production.");
  process.exit(1);
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL. Without it, `npm run dev` creates and seeds a local database.");
  process.exit(1);
}

const database = await connectPostgres(url);
try {
  await seed(database);
  console.log("Demo data created.");
} finally {
  await database.close();
}
