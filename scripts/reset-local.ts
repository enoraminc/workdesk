import { rm } from "node:fs/promises";

// Stop `npm run dev` first. The next start creates and seeds a new database.
await rm(".data/database", { recursive: true, force: true });
console.log("Local database removed.");
