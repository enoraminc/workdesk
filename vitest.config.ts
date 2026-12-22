import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/db/**/*.test.ts"],
    // Each database test file migrates its own database first.
    hookTimeout: 30_000,
    testTimeout: 15_000,
    // Roles belong to the whole server, so on a real one the files take turns.
    fileParallelism: !process.env.TEST_DATABASE_URL,
  },
});
