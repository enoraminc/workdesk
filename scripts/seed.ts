import { connectPostgres } from "@/server/db/postgres";
import { assertSeedable, seed } from "@/server/db/seed";

// The local database seeds itself. This is for trying the demo on a server:
//   DATABASE_URL=... npm run db:seed [-- --allow-remote]
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL. Without it, `npm run dev` creates and seeds a local database.");
  process.exit(1);
}
try {
  assertSeedable(url, {
    production: process.env.NODE_ENV === "production",
    allowRemote: process.argv.includes("--allow-remote"),
  });
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const database = await connectPostgres(url);
try {
  await seed(database);
  console.log("Demo data created.");
} finally {
  await database.close();
}
