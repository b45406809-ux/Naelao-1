import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PRODUCT_END_USER_PATH_PATTERNS } from "../../workers/router/src/index.js";
import { buildD028Triage, normalizeLiteral } from "./helpers/d028-triage";
import { ROOT } from "./helpers/repo";

// D-028 triage aid. The fixture is generated from source (static analysis); this test fails when the shell, the router
// allowlist, or the downstream role floors change without regenerating it:  UPDATE_D028=1 pnpm exec vitest run ... d028
const FIXTURE = join(ROOT, "tests/contract/fixtures/d028-triage.json");

describe("D-028 triage fixture", () => {
  const built = buildD028Triage();

  it("regenerates identically (run with UPDATE_D028=1 to refresh the committed fixture)", () => {
    if (process.env.UPDATE_D028 === "1")
      writeFileSync(FIXTURE, `${JSON.stringify(built, null, 2)}\n`);
    expect(existsSync(FIXTURE)).toBe(true);
    expect(JSON.parse(readFileSync(FIXTURE, "utf8"))).toEqual(
      JSON.parse(JSON.stringify(built))
    );
  });

  it("covers every shell /v1 call site that is not on the end-user allowlist (matches the ratchet count)", () => {
    // Guards against the scan finding nothing; opening paths lowers the real number (owner approved 50, 2026-12-27).
    expect(built._meta.call_sites).toBeGreaterThan(50);
    expect(built._meta.call_sites).toBeLessThanOrEqual(136); // BASELINE in shell-router-paths.test.ts
  });

  it("every entry has a caller and a verdict, and every router route exists (the other test pins that)", () => {
    for (const [path, entry] of Object.entries(built.paths)) {
      expect(entry.shell_caller_file.length, path).toBeGreaterThan(0);
      expect(["likely_bug", "likely_owner_only", "unknown"]).toContain(
        entry.triage
      );
      expect(entry.router_route_exists, path).toBe(true);
    }
  });

  it("does not count unused Shell tunnel API wrappers as proven Product-user flows", () => {
    const expected: Array<[string, string]> = [
      ["/v1/spaces/:p/tunnels", "listNamedTunnels"],
      ["/v1/spaces/:p/tunnels/enrollment", "createTunnelEnrollment"],
      ["/v1/spaces/:p/tunnels/:p/:p", "updateNamedTunnel"],
    ];
    for (const [path, fn] of expected) {
      expect(built.paths[path]?.shell_functions, path).toContain(fn);
      expect(built.paths[path]?.triage, path).toBe("unknown");
      expect(built.paths[path]?.basis, path).toContain(
        "no caller elsewhere under apps/shell/src"
      );
    }
  });

  it("keeps genuinely dynamic suffixes unknown and expands the two known Shell path builders", () => {
    expect(
      normalizeLiteral("/v1/spaces/${spaceId}/apps/${appId}${suffix}")
    ).toBe("/v1/spaces/:p/apps/*");
    expect(built.paths["/v1/spaces/"]).toBeUndefined();
    expect(built.paths["/v1/spaces/:p/apps/"]).toBeUndefined();
    expect(built.paths["/v1/spaces/:p/apps/*"]).toBeUndefined();

    const projectStorage =
      built.paths["/v1/spaces/:p/projects/:p/apps/:p/api/storage"];
    expect(projectStorage?.shell_functions).toContain(
      "callProjectExtensionStorageUsage"
    );
    expect(projectStorage?.router_route_exists).toBe(true);

    for (const endpoint of [
      "/api/data",
      "/api/storage",
      "/api/settings",
      "/api/assistant-voice",
      "/api/template-setup",
      "/api/phone-dashboard",
      "/api/phone-simulate",
      "/mcp",
    ]) {
      const path = `/v1/spaces/:p/apps/:p${endpoint}`;
      const allowed = PRODUCT_END_USER_PATH_PATTERNS.some((pattern) =>
        pattern.test(path.replace(/^\/v1/, "").replace(/:p/g, "x"))
      );
      if (allowed) {
        expect(built.paths[path], path).toBeUndefined();
        continue;
      }
      expect(built.paths[path]?.shell_functions, path).toContain(
        "callSpaceSharedExtensionApi"
      );
      expect(built.paths[path]?.router_route_exists, path).toBe(true);
    }
  });

  it("does not flag finite allowlisted action paths or module-level URL bases", () => {
    expect(built.paths["/v1/spaces/:p"]).toBeUndefined();
    for (const path of [
      "/v1/spaces/:p/bot-ownership-transfers/:p/accept",
      "/v1/spaces/:p/bot-ownership-transfers/:p/decline",
      "/v1/spaces/:p/bot-ownership-transfers/:p/cancel",
      "/v1/spaces/:p/projects/:p/learnings/:p/approve",
      "/v1/spaces/:p/projects/:p/learnings/:p/reject",
      "/v1/spaces/:p/groups/:p/board/:p/claim",
      "/v1/spaces/:p/groups/:p/board/:p/submit",
      "/v1/spaces/:p/groups/:p/board/:p/review",
      "/v1/spaces/:p/groups/:p/board/:p/vote",
    ]) {
      expect(
        PRODUCT_END_USER_PATH_PATTERNS.some((pattern) =>
          pattern.test(path.replace(/^\/v1/, "").replace(/:p/g, "x"))
        ),
        path
      ).toBe(true);
      expect(built.paths[path], path).toBeUndefined();
    }
  });
});
