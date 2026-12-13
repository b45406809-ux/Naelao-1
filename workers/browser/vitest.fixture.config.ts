import { defineConfig } from "vitest/config";
import base from "./vitest.config";

// Fixture-site browser tests (D08b.8 T1) drive a real local Chromium, so they run in their own
// lane rather than the default unit suite. Set NAELAO_FIXTURE_CHROMIUM to the browser binary.
export default defineConfig({
  resolve: base.resolve,
  test: { environment: "node", include: ["fixture/**/*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false },
});
