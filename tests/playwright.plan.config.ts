import { defineConfig, devices } from "@playwright/test";
import path from "node:path";

const repoRoot = path.resolve(
  process.cwd().endsWith(`${path.sep}tests`) ? ".." : process.cwd()
);

export default defineConfig({
  testDir: "./plan/browser",
  testMatch: "**/*.spec.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: "line",
  use: {
    // The shell registers a service worker, and WebKit sends its requests past page.route, which these tests rely on.
    serviceWorkers: "block",
    baseURL: process.env.NAELAO_SHELL_URL ?? "http://127.0.0.1:3100",
    trace: "retain-on-failure",
    launchOptions: {
      executablePath:
        process.env.NAELAO_BROWSER_EXECUTABLE ??
        (process.platform === "win32"
          ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
          : undefined),
    },
  },
  webServer: [
    {
      command: "node tests/plan/support/browser-space-worker.mjs",
      cwd: repoRoot,
      url: "http://127.0.0.1:8788/__runtime_ready",
      reuseExistingServer: !process.env.CI,
      // The synthetic Spaces worker applies the full additive migration history before serving.
      // Keep this above cold-start time without changing any journey assertion or test timeout.
      timeout: 360_000,
    },
    {
      command: "NAELAO_REAL_SPACE_BACKEND=http://127.0.0.1:8788 node tests/plan/support/assistant-journey-api.mjs",
      cwd: repoRoot,
      url: "http://127.0.0.1:8787/__health",
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      command:
        "NEXT_PUBLIC_API_URL=http://127.0.0.1:8787 ./node_modules/.bin/next dev -p 3100",
      cwd: path.join(repoRoot, "apps", "shell"),
      url: "http://127.0.0.1:3100",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command:
        "NEXT_PUBLIC_API_URL=http://127.0.0.1:8787 ./node_modules/.bin/next dev -p 3000",
      cwd: path.join(repoRoot, "apps", "dashboard"),
      url: "http://127.0.0.1:3000/login",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: "NEXT_PUBLIC_API_URL=http://127.0.0.1:8787 ./node_modules/.bin/next dev -p 3001",
      cwd: path.join(repoRoot, "apps", "portal"),
      url: "http://127.0.0.1:3001/catalog",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: "NEXT_PUBLIC_API_URL=http://127.0.0.1:8787 ./node_modules/.bin/next dev -p 3002",
      cwd: path.join(repoRoot, "apps", "marketplace-web"),
      url: "http://127.0.0.1:3002/login",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
  // D22.W2: the viewports come from docs/quality/journeys.json; tests/unit/d22-viewports.test.ts keeps them equal.
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    { name: "mobile-chromium", use: { ...devices["Pixel 7"], viewport: { width: 360, height: 780 } } },
    { name: "mobile-webkit", use: { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } } },
    { name: "tablet", use: { ...devices["iPad (gen 7)"], viewport: { width: 768, height: 1024 } } },
  ],
});
