import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

// NQA04: deploy preflight (spec 6.3). One failing fixture per defect D-002/008/010/012/015/018/019/020
// plus a passing fixture. Fixtures are copies of infra/scripts/deploy-preflight/fixtures/pass with
// one mutation each, so a failure is attributable to exactly that defect.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "infra/scripts/deploy-preflight.mjs");
const BASE = join(ROOT, "infra/scripts/deploy-preflight/fixtures/pass");

type Row = { check: string; subject: string; status: string; detail: string; defect: string };
type Run = { code: number | null; rows: Row[]; stderr: string };

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "preflight-")); cpSync(BASE, dir, { recursive: true }); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}): Run {
  const r = spawnSync("node", [CLI, ...args, "--json"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...env },
  });
  let rows: Row[] = [];
  try { rows = JSON.parse(r.stdout); } catch { /* usage error */ }
  return { code: r.status, rows, stderr: r.stderr };
}
const fx = (envName: string, extra: string[] = [], env: Record<string, string> = {}) =>
  run(["--env", envName, "--fixture", dir, ...extra], env);
const edit = (file: string, fn: (s: string) => string) => {
  const p = join(dir, file);
  writeFileSync(p, fn(readFileSync(p, "utf8")));
};
const editJson = (file: string, fn: (j: any) => void) => edit(file, (s) => { const j = JSON.parse(s); fn(j); return JSON.stringify(j, null, 1); });
const fails = (r: Run) => r.rows.filter((x) => x.status === "fail");
const failFor = (r: Run, defect: string) => fails(r).filter((x) => x.defect === defect);

describe("deploy preflight fixtures", () => {
  it("passing fixture is all green for staging and production (static + live)", () => {
    for (const e of ["staging", "production"]) {
      const r = fx(e);
      expect(fails(r), JSON.stringify(fails(r))).toEqual([]);
      expect(r.code).toBe(0);
      expect(r.rows.length).toBeGreaterThan(30);
    }
  });

  it("D-002: dashboard tenant secret missing on spaces fails live; tenant id mismatch fails", () => {
    editJson("live.json", (j) => { j.production.secrets["naelao-spaces-production"] = ["PLATFORM_SECRET"]; });
    let r = fx("production");
    expect(r.code).toBe(1);
    expect(failFor(r, "D-002").some((x) => x.check === "secrets" && /NAELAO_DASHBOARD_TENANT_ID/.test(x.detail))).toBe(true);
    // mismatch between the configured value and the house org id
    rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), "preflight-")); cpSync(BASE, dir, { recursive: true });
    editJson("live.json", (j) => { j.production.env.NAELAO_DASHBOARD_TENANT_ID = "org-someone-else"; });
    r = fx("production");
    expect(failFor(r, "D-002").some((x) => x.check === "dashboard-tenant")).toBe(true);
  });

  it("D-008: a workflow deploying agents without the build pin fails; agents deploy needs the entrypoint marker", () => {
    edit(".github/workflows/deploy-staging.yml", (s) =>
      s.replace("run: infra/scripts/deploy-agents.sh staging", "run: npx wrangler deploy --env=staging --config=workers/agents/wrangler.toml"));
    let r = fx("staging", ["--offline"]);
    expect(r.code).toBe(1);
    expect(failFor(r, "D-008").some((x) => x.check === "agents-deploy-path")).toBe(true);

    r = fx("staging", ["--offline", "--worker", "agents", "--deploy"]);
    expect(r.code).toBe(1);
    expect(failFor(r, "D-008").some((x) => x.check === "agents-entrypoint")).toBe(true);
    r = fx("staging", ["--offline", "--worker", "agents", "--deploy"], { NAELAO_DEPLOY_VIA: "deploy-agents.sh" });
    expect(r.code).toBe(0);
  });

  it("D-010: house org on the free plan (or missing) fails", () => {
    editJson("live.json", (j) => { j.production.houseOrg[0].plan_tier = "free"; });
    let r = fx("production");
    expect(r.code).toBe(1);
    expect(failFor(r, "D-010").some((x) => /plan_tier free/.test(x.detail))).toBe(true);
    editJson("live.json", (j) => { j.production.houseOrg = []; });
    r = fx("production");
    expect(failFor(r, "D-010").length).toBeGreaterThan(0);
  });

  it("D-012: no LLM gateway/provider secret on agents fails", () => {
    editJson("live.json", (j) => { j.staging.secrets["naelao-agents-staging"] = ["PLATFORM_SECRET"]; });
    const r = fx("staging");
    expect(r.code).toBe(1);
    expect(failFor(r, "D-012").some((x) => /OPENROUTER_API_KEY/.test(x.detail))).toBe(true);
  });

  it("D-015: no email binding on notifications fails", () => {
    edit("workers/notifications/wrangler.toml", (s) => s.replace('[[env.production.send_email]]\nname = "EMAIL"\n', ""));
    const r = fx("production", ["--offline"]);
    expect(r.code).toBe(1);
    expect(failFor(r, "D-015").some((x) => x.check === "email-binding")).toBe(true);
  });

  it("D-018: empty plain var and a var shadowing a secret both fail", () => {
    edit("workers/analytics/wrangler.toml", (s) => s.replaceAll('CF_ACCOUNT_ID = "0123456789abcdef0123456789abcdef"', 'CF_ACCOUNT_ID = ""'));
    let r = fx("production", ["--offline"]);
    expect(failFor(r, "D-018").some((x) => x.check === "vars-nonempty" && /CF_ACCOUNT_ID/.test(x.detail))).toBe(true);

    rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), "preflight-")); cpSync(BASE, dir, { recursive: true });
    edit("workers/router/wrangler.toml", (s) => s.replace('production", PLATFORM_APEX = "naelao.com" }', 'production", PLATFORM_APEX = "naelao.com", JWT_SECRET = "oops" }'));
    r = fx("production", ["--offline"]);
    expect(r.code).toBe(1);
    expect(failFor(r, "D-018").some((x) => x.check === "secret-not-var" && /JWT_SECRET/.test(x.detail))).toBe(true);
  });

  it("D-019: custom domain not attached live, or route missing in wrangler.toml, fails", () => {
    editJson("live.json", (j) => { j.production.domains = j.production.domains.filter((d: any) => d.hostname !== "agentport.naelao.com"); });
    let r = fx("production");
    expect(r.code).toBe(1);
    expect(failFor(r, "D-019").some((x) => x.check === "custom-domain" && x.subject === "agentport.naelao.com")).toBe(true);

    rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), "preflight-")); cpSync(BASE, dir, { recursive: true });
    edit("workers/agentport/wrangler.toml", (s) => s.replace('[[env.production.routes]]\npattern = "agentport.naelao.com/*"\nzone_name = "naelao.com"\n', ""));
    r = fx("production", ["--offline"]);
    expect(failFor(r, "D-019").some((x) => x.check === "domain-declared")).toBe(true);
    // wrong target is also a failure
    rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), "preflight-")); cpSync(BASE, dir, { recursive: true });
    editJson("live.json", (j) => { j.production.domains.find((d: any) => d.hostname === "api.naelao.com").target = "naelao-spaces-production"; });
    r = fx("production");
    expect(failFor(r, "D-019").some((x) => /expected naelao-router-production/.test(x.detail))).toBe(true);
  });

  it("D-020: frontend build without NEXT_PUBLIC_API_URL (or wrong production value) fails", () => {
    editJson("frontend-env.json", (j) => { delete j.production.shell.NEXT_PUBLIC_API_URL; });
    let r = fx("production", ["--offline"]);
    expect(r.code).toBe(1);
    expect(failFor(r, "D-020").some((x) => /NEXT_PUBLIC_API_URL missing/.test(x.detail))).toBe(true);

    rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), "preflight-")); cpSync(BASE, dir, { recursive: true });
    editJson("frontend-env.json", (j) => { j.production.shell.NEXT_PUBLIC_WS_GATEWAY_URL = "wss://ws-staging.naelao.com"; });
    r = fx("production", ["--offline"]);
    expect(failFor(r, "D-020").some((x) => /NEXT_PUBLIC_WS_GATEWAY_URL/.test(x.detail))).toBe(true);

    // workflow-only mode: a build step that drops the variable
    rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), "preflight-")); cpSync(BASE, dir, { recursive: true });
    rmSync(join(dir, "frontend-env.json"));
    edit(".github/workflows/deploy-prod.yml", (s) => s.replace(/\s+NEXT_PUBLIC_API_URL:.*\n/, "\n"));
    r = fx("production", ["--offline"]);
    expect(failFor(r, "D-020").length).toBe(1);
  });

  it("bindings, callees and offline mode", () => {
    edit("workers/spaces/wrangler.toml", (s) => s.replace(/\[\[env\.production\.d1_databases\]\][\s\S]*$/, ""));
    let r = fx("production", ["--offline"]);
    expect(fails(r).some((x) => x.check === "bindings-declared" && /PLATFORM_DB/.test(x.detail))).toBe(true);
    rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), "preflight-")); cpSync(BASE, dir, { recursive: true });
    edit("workers/router/wrangler.toml", (s) => s.replace('service = "naelao-spaces-production"', 'service = "naelao-ghost-production"'));
    r = fx("production", ["--offline"]);
    expect(fails(r).some((x) => x.check === "service-callees" && /ghost/.test(x.detail))).toBe(true);
    // offline never emits live rows
    r = fx("production", ["--offline"]);
    expect(r.rows.some((x) => ["secrets", "deployed", "custom-domain", "house-org"].includes(x.check))).toBe(false);
  });

  it("usage error exits 2", () => {
    expect(run(["--env", "dev"]).code).toBe(2);
  });
});

describe("deploy preflight against the real repo (--offline)", () => {
  // Real drift is a finding. Known, tracked drift is allow-listed by check name so any NEW failure
  // fails this test; remove an entry when its fix lands.
  const KNOWN = new Set(["agents-deploy-path"]); // D-008: deploy-staging.yml/deploy-prod.yml run `wrangler deploy` for agents without WORKFLOW_BUILD_ID
  for (const e of ["staging", "production"]) {
    it(`${e}: no unexpected static drift`, () => {
      const r = run(["--env", e, "--offline"]);
      expect(r.rows.length).toBeGreaterThan(60);
      const unexpected = fails(r).filter((x) => !KNOWN.has(x.check));
      expect(unexpected, JSON.stringify(unexpected)).toEqual([]);
    });
  }
});
