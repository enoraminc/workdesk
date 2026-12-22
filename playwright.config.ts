import { defineConfig } from "@playwright/test";

const PORT = 3100;

// PLAYWRIGHT_CHANNEL=chrome uses the Chrome that is already installed instead
// of the browser from `npx playwright install chromium`.
const channel = process.env.PLAYWRIGHT_CHANNEL;

export default defineConfig({
  testDir: "tests/e2e",
  // Generous, because the development server compiles each page on first use.
  timeout: 150_000,
  expect: { timeout: 30_000 },
  forbidOnly: !!process.env.CI,
  reporter: "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure", ...(channel && { channel }) },
  webServer: {
    // A new in-memory database with the demo data, separate from .data/.
    command: `npx next dev --port ${PORT}`,
    env: { LOCAL_DATABASE: "memory://", APP_ORIGIN: `http://localhost:${PORT}` },
    url: `http://localhost:${PORT}/sign-in`,
    timeout: 60_000,
    reuseExistingServer: false,
  },
});
