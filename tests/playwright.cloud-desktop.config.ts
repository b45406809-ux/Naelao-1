import { defineConfig, devices } from "@playwright/test";
import path from "node:path";

const root = path.resolve(process.cwd());

export default defineConfig({
  testDir: "./plan/browser",
  testMatch: "19-cloud-desktop.spec.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  reporter: "line",
  use: {
    serviceWorkers: "block",
    baseURL: process.env.NAELAO_SHELL_URL ?? "http://127.0.0.1:3100",
    trace: "retain-on-failure",
    launchOptions: {
      executablePath: process.env.NAELAO_BROWSER_EXECUTABLE ?? undefined,
    },
  },
  webServer: [
    {
      command: "node tests/plan/support/browser-space-worker.mjs",
      cwd: root,
      url: "http://127.0.0.1:8788/__runtime_ready",
      reuseExistingServer: !process.env.CI,
      timeout: 360_000,
    },
    {
      command: "NAELAO_REAL_SPACE_BACKEND=http://127.0.0.1:8788 node tests/plan/support/assistant-journey-api.mjs",
      cwd: root,
      url: "http://127.0.0.1:8787/__health",
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      command: "NEXT_PUBLIC_API_URL=http://127.0.0.1:8787 ./node_modules/.bin/next dev -p 3100",
      cwd: path.join(root, "apps", "shell"),
      url: "http://127.0.0.1:3100",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    { name: "mobile-chromium", use: { ...devices["Pixel 7"], viewport: { width: 360, height: 780 } } },
  ],
});
