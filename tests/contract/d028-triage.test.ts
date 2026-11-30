import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildD028Triage } from "./helpers/d028-triage";
import { ROOT } from "./helpers/repo";

// D-028 triage aid. The fixture is generated from source (static analysis); this test fails when the shell, the router
// allowlist, or the downstream role floors change without regenerating it:  UPDATE_D028=1 pnpm exec vitest run ... d028
const FIXTURE = join(ROOT, "tests/contract/fixtures/d028-triage.json");

describe("D-028 triage fixture", () => {
  const built = buildD028Triage();

  it("regenerates identically (run with UPDATE_D028=1 to refresh the committed fixture)", () => {
    if (process.env.UPDATE_D028 === "1") writeFileSync(FIXTURE, `${JSON.stringify(built, null, 2)}\n`);
    expect(existsSync(FIXTURE)).toBe(true);
    expect(JSON.parse(readFileSync(FIXTURE, "utf8"))).toEqual(JSON.parse(JSON.stringify(built)));
  });

  it("covers every shell /v1 call site that is not on the end-user allowlist (matches the ratchet count)", () => {
    expect(built._meta.call_sites).toBeGreaterThan(100);
    expect(built._meta.call_sites).toBeLessThanOrEqual(136); // BASELINE in shell-router-paths.test.ts
  });

  it("every entry has a caller and a verdict, and every router route exists (the other test pins that)", () => {
    for (const [path, entry] of Object.entries(built.paths)) {
      expect(entry.shell_caller_file.length, path).toBeGreaterThan(0);
      expect(["likely_bug", "likely_owner_only", "unknown"]).toContain(entry.triage);
      expect(entry.router_route_exists, path).toBe(true);
    }
  });
});
