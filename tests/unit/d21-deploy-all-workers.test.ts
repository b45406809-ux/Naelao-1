import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

// D21-01 (spec D21.M4.1): deploy-all-workers.sh stops at the first failed worker (set -e semantics)
// and rolls back the workers it already deployed, newest first. A fake deploy and rollback worker
// record their calls to a log so the order and the stop point are observable.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(ROOT, "infra/scripts/deploy-all-workers.sh");
const WORKERS = [
  "analytics", "email", "ws-gateway", "portal-router", "agentport", "spaces", "billing", "credentials",
  "notifications", "knowledge", "browser", "mcp-hub", "sandboxes", "eval", "marketplace", "auth",
  "provisioner", "workflows", "router", "artifact", "agents",
];

let dir: string;
let log: string;

const FAKE_DEPLOY = `#!/usr/bin/env bash
set -euo pipefail
echo "deploy $1 $2" >> "$FAKE_LOG"
if [ "$1" = "$FAKE_FAIL_DEPLOY" ]; then exit 1; fi
`;
const FAKE_ROLLBACK = `#!/usr/bin/env bash
set -euo pipefail
echo "rollback $1 $2" >> "$FAKE_LOG"
if [ "$1" = "$FAKE_FAIL_ROLLBACK" ]; then echo "rollback refused for $1" >&2; exit 1; fi
`;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "d21-deploy-"));
  log = join(dir, "calls.log");
  writeFileSync(join(dir, "deploy.sh"), FAKE_DEPLOY);
  writeFileSync(join(dir, "rollback.sh"), FAKE_ROLLBACK);
  chmodSync(join(dir, "deploy.sh"), 0o755);
  chmodSync(join(dir, "rollback.sh"), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync("bash", [SCRIPT, ...args], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      NAELAO_DEPLOY_WORKER: join(dir, "deploy.sh"),
      NAELAO_ROLLBACK_WORKER: join(dir, "rollback.sh"),
      FAKE_LOG: log,
      FAKE_FAIL_DEPLOY: "",
      FAKE_FAIL_ROLLBACK: "",
      ...env,
    },
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, calls };
}

describe("D21-01 deploy-all-workers.sh", () => {
  it("deploys all 21 workers in order when every deploy succeeds", () => {
    const r = run(["staging"]);
    expect(r.code).toBe(0);
    expect(r.calls).toEqual(WORKERS.map((w) => `deploy ${w} staging`));
    expect(r.calls.filter((c) => c.startsWith("rollback"))).toEqual([]);
  });

  it("stops at the first failed worker and never attempts the rest", () => {
    const r = run(["staging"], { FAKE_FAIL_DEPLOY: "agentport" });
    expect(r.code).toBe(1);
    const deployed = WORKERS.slice(0, 5);
    expect(r.calls.filter((c) => c.startsWith("deploy"))).toEqual(deployed.map((w) => `deploy ${w} staging`));
    expect(r.calls.some((c) => c.includes("spaces"))).toBe(false);
  });

  it("rolls back the already-deployed workers newest first, excluding the failed one", () => {
    const r = run(["staging"], { FAKE_FAIL_DEPLOY: "agentport" });
    const rollbacks = r.calls.filter((c) => c.startsWith("rollback"));
    expect(rollbacks).toEqual(["rollback portal-router staging", "rollback ws-gateway staging",
      "rollback email staging", "rollback analytics staging"]);
    expect(rollbacks.some((c) => c.includes("agentport"))).toBe(false);
    expect(r.stdout + r.stderr).toContain("Failed workers: agentport");
  });

  it("keeps rolling back the others when one rollback fails, and still exits 1", () => {
    const r = run(["staging"], { FAKE_FAIL_DEPLOY: "portal-router", FAKE_FAIL_ROLLBACK: "ws-gateway" });
    expect(r.code).toBe(1);
    expect(r.calls).toContain("rollback ws-gateway staging");
    expect(r.calls).toContain("rollback email staging");
    expect(r.stdout + r.stderr).toContain("Rollback failed: ws-gateway");
  });

  it("rejects an unknown environment before any deploy", () => {
    const r = run(["qa"]);
    expect(r.code).toBe(2);
    expect(r.calls).toEqual([]);
  });
});
