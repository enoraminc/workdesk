import { defineConfig } from "@playwright/test";

const PORT = 3100;

// With TEST_DATABASE_URL: the production build on a real Postgres server, as in
// CI. Run `npm run build` first. Without it: the development server on a new
// in-memory database, separate from .data/.
const onServer = !!process.env.TEST_DATABASE_URL;

// PLAYWRIGHT_CHANNEL=chrome uses the Chrome that is already installed instead
// of the browser from `npx playwright install chromium`.
const channel = process.env.PLAYWRIGHT_CHANNEL;

export default defineConfig({
  testDir: "tests/e2e",
  // Generous, because the development server compiles each page on first use.
  timeout: 150_000,
  expect: { timeout: 30_000 },
  forbidOnly: !!process.env.CI,
  workers: 1,
  reporter: "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure", ...(channel && { channel }) },
  webServer: {
    command: onServer ? `npx tsx tests/e2e/server.ts ${PORT}` : `npx next dev --port ${PORT}`,
    env: onServer ? {} : { LOCAL_DATABASE: "memory://", APP_ORIGIN: `http://localhost:${PORT}` },
    url: `http://localhost:${PORT}/sign-in`,
    timeout: 90_000,
    reuseExistingServer: false,
  },
});
