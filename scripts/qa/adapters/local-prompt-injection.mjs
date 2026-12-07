import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { detectPromptInjection } from "../../../packages/moderation/dist/index.js";
import { mintInternalToken, verifyQaSeedRequest } from "../../../packages/http/dist/index.js";

const FIXTURE_PATH = "tests/fixtures/attacks/synthetic.jsonl";

export async function runCase({ case: item }) {
  const execution = item?.execution;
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
