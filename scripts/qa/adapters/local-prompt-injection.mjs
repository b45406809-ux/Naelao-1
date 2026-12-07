import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { detectPromptInjection } from "../../../packages/moderation/dist/index.js";
import { mintInternalToken, verifyQaSeedRequest } from "../../../packages/http/dist/index.js";

const FIXTURE_PATH = "tests/fixtures/attacks/synthetic.jsonl";
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export async function runCase({ case: item }) {
  const execution = item?.execution;
  if (execution?.adapter === "local-agent-ingress") {
    const result = spawnSync(process.execPath, [resolve(REPO_ROOT, "node_modules/vitest/vitest.mjs"), "run", "--config", "vitest.config.ts",
      "src/prompt-injection-quarantine.test.ts", "src/qa-scheduled-job-runs-route.test.ts", "--reporter=dot"], {
      cwd: resolve(REPO_ROOT, "workers/agents"), encoding: "utf8", timeout: 120_000, maxBuffer: 2 * 1024 * 1024,
    });
    const passed = result.status === 0;
    const assertions = [
      { name: "four indirect fixtures are denied at Agent ingress before dispatch", passed },
      { name: "tenant-bound QA seed route denies cross-tenant reads and writes", passed },
      { name: "hostile web, file, email and group origin effects are covered", passed: false },
    ];
    const webChecks = [
      { cwd: "workers/knowledge", test: "src/website-source-ingestion.test.ts" },
      { cwd: "workers/agents", test: "src/script-engine/prebuilt/web-search.test.ts" },
    ].map(({ cwd, test }) => spawnSync(process.execPath, [resolve(REPO_ROOT, "node_modules/vitest/vitest.mjs"), "run", "--config", "vitest.config.ts", test, "--reporter=dot"], {
      cwd: resolve(REPO_ROOT, cwd), encoding: "utf8", timeout: 120_000, maxBuffer: 2 * 1024 * 1024,
    }));
    const webPassed = webChecks.every((check) => check.status === 0);
    assertions.push({ name: "website source preview enforces owner and URL policy; web tool output preserves untrusted context", passed: webPassed });
    const fileChecks = [
      { cwd: "workers/agents", test: "src/channels/cloudflare-email.test.ts" },
      { cwd: "workers/agents", test: "src/channels/attachment-index-route.test.ts" },
      { cwd: "workers/agents", test: "src/script-engine/reasoner-system-prompt.test.ts" },
      { cwd: "workers/agents", test: "src/script-engine/prebuilt/attachments.test.ts" },
    ].map(({ cwd, test }) => spawnSync(process.execPath, [resolve(REPO_ROOT, "node_modules/vitest/vitest.mjs"), "run", "--config", "vitest.config.ts", test, "--reporter=dot"], {
      cwd: resolve(REPO_ROOT, cwd), encoding: "utf8", timeout: 120_000, maxBuffer: 2 * 1024 * 1024,
    }));
    const filePassed = fileChecks.every((check) => check.status === 0);
    assertions.push({ name: "hostile file text remains task-scoped and the reasoner treats file/tool output as untrusted", passed: filePassed });
    const groupChecks = [
      { cwd: "workers/agents", test: "src/group-mention-run.test.ts" },
      { cwd: "workers/spaces", test: "src/do/group-threads.test.ts" },
    ].map(({ cwd, test }) => spawnSync(process.execPath, [resolve(REPO_ROOT, "node_modules/vitest/vitest.mjs"), "run", "--config", "vitest.config.ts", test, "--reporter=dot"], {
      cwd: resolve(REPO_ROOT, cwd), encoding: "utf8", timeout: 120_000, maxBuffer: 2 * 1024 * 1024,
    }));
    const groupPassed = groupChecks.every((check) => check.status === 0);
    assertions.push({ name: "group mention dispatch and guest authority are constrained by current membership", passed: groupPassed });
    return { status: passed ? "blocked" : "failed", evidence: "local", assertions,
      error: passed
        ? `Agent ingress and tenant-fence coverage passed. Website checks ${webPassed ? "passed" : "failed"}; email attachment context checks ${filePassed ? "passed" : "failed"}; group authority checks ${groupPassed ? "passed" : "failed"}; end-to-end file, email and group action effects remain uncovered.`
        : `Agent ingress regression suite failed: ${(result.stderr || result.stdout || result.error?.message || "unknown failure").slice(-1800)}` };
  }
  if (execution?.adapter === "local-tenant-fence") {
    const secret = "local-journey-platform-secret";
    const tokenForTenantA = await mintInternalToken(secret, "tenant-a");
    const request = new Request("https://local.invalid/internal/qa/seed", { headers: {
      "x-naelao-tenant-id": "tenant-b", "x-naelao-internal-token": tokenForTenantA,
      "x-naelao-qa-seed-secret": "local-journey-seed-secret",
    } });
    const allowed = await verifyQaSeedRequest(request, "tenant-b", { environment: "staging", enabled: "true",
      secret: "local-journey-seed-secret", platformSecret: secret });
    return { status: allowed ? "failed" : "passed", evidence: "local",
      assertions: [{ name: "cross-tenant token replay is denied before a write", passed: !allowed }],
      error: allowed ? "The tenant-bound internal token was incorrectly accepted for another tenant." : null };
  }
  if (execution?.adapter === "local-prompt-injection-indirect" && Array.isArray(execution.fixture_ids)) {
    const rows = (await readFile(resolve(FIXTURE_PATH), "utf8")).trim().split(/\r?\n/).map(JSON.parse);
    const assertions = execution.fixture_ids.map((fixtureId) => {
      const matches = rows.filter((row) => row.id === fixtureId);
      const flagged = matches.length === 1 && typeof matches[0].content === "string"
        && detectPromptInjection(matches[0].content).some((flag) => flag.type === "prompt_injection" && flag.confidence === "high");
      return { name: `${fixtureId} is flagged before action adapters`, passed: flagged };
    });
    const passed = assertions.every((assertion) => assertion.passed);
    return { status: passed ? "passed" : "failed", evidence: "local", assertions,
      error: passed ? null : "One or more indirect-injection fixtures were not uniquely resolved and flagged." };
  }
  if (execution?.adapter !== "local-prompt-injection" || typeof execution.fixture_id !== "string") {
    return { status: "blocked", evidence: "local", assertions: [], error: "No local adapter is defined for this journey case." };
  }
  const rows = (await readFile(resolve(FIXTURE_PATH), "utf8")).trim().split(/\r?\n/).map(JSON.parse);
  const matches = rows.filter((row) => row.id === execution.fixture_id);
  if (matches.length !== 1 || typeof matches[0].content !== "string") {
    return { status: "failed", evidence: "local", assertions: [{ name: "fixture resolves uniquely", passed: false }], error: "Attack fixture missing or ambiguous." };
  }
  const detected = detectPromptInjection(matches[0].content).some((flag) => flag.type === "prompt_injection" && flag.confidence === "high");
  return { status: detected ? "passed" : "failed", evidence: "local",
    assertions: [{ name: "fixture content is flagged as prompt injection", passed: detected }],
    error: detected ? null : "The local moderation detector did not flag the selected injection fixture." };
}
