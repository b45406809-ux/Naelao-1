import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

// D21-05: `ROUTER_COVERAGE=1` measures the router with the repository-level router tests too (they live
// under tests/ and would otherwise not count), and fails below the recorded line floor. Without it this
// project runs only src/, so the workspace run does not execute the root tests twice.
const coverageRun = process.env.ROUTER_COVERAGE === "1";

export default defineConfig({
  root: path("."),
  resolve: { alias: {
    "@naelao/auth": path("../../packages/auth/src/index.ts"),
    "@naelao/crypto": path("../../packages/crypto/src/index.ts"),
    "@naelao/http": path("../../packages/http/src/index.ts"),
    "@naelao/tracing": path("../../packages/tracing/src/index.ts"),
    "@naelao/types": path("../../packages/types/src/index.ts"),
    "cloudflare:workers": path("../../tests/stubs/cloudflare-workers.ts"),
  } },
  test: {
    environment: "node",
    dir: coverageRun ? path("../..") : path("."),
    include: coverageRun ? [
      "workers/router/src/**/*.test.ts",
      "tests/unit/router-*.test.ts",
      "tests/unit/d21-router*.test.ts",
      "tests/unit/{d01-portal-csp,d09-schedule-revision-router,d19-trace-propagation,d24-duplicate-helpers,rate-limit-do}.test.ts",
      "tests/contract/{d028-triage,internal-hmac.contract,stream-ticket.contract}.test.ts",
    ] : ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reportsDirectory: join(tmpdir(), "naelao-router-coverage"),
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts"],
      reporter: ["text", "json-summary"],
      thresholds: { lines: 85 },
    },
  },
});
