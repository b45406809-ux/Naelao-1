import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Template tests run through ctx.exports and a Worker Loader. Each was missing on staging with every other test green.
it("deploys what the template test runner needs", () => {
  const config = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  expect(/^compatibility_flags = .*"enable_ctx_exports"/m.test(config)).toBe(true);
  expect(config).toContain("[[env.staging.worker_loaders]]");
  const { devDependencies } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { devDependencies: Record<string, string> };
  // Wrangler 3 ignores worker_loaders with only a warning.
  expect(Number(/\d+/.exec(devDependencies["wrangler"] ?? "")?.[0] ?? 0)).toBeGreaterThanOrEqual(4);
});
