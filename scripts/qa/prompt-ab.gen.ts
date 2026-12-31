// Temporary (token cut, 2026-12-31): copied into workers/agents/src/script-engine by .github/workflows/prompt-ab.yml to
// write the first-step request each task would send, with the code as checked out. OUT names the file to write.
import { it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_WORKING_MODEL } from "@naelao/billing-core";
import { GatewayReasoner } from "./reasoner";
import { defaultManifest } from "./prompt-assembly";
import { framePlannerFirstGoal } from "./planner-first";
import { ScriptToolSurface } from "./tool-surface";
import { DEFAULT_NAELAO_AGENT } from "./profiles";
import { UNIVERSAL_PLANNER_PREBUILTS } from "./agent-topology";

const model = DEFAULT_WORKING_MODEL;
const evidence = { id: model.slice(11), model, name: "GLM", contextLength: 1_000_000, promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"], catalogObservedAt: new Date().toISOString() };
const bucket = { list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }), get: async () => null, head: async () => null };

it("writes the requests", async () => {
  const rows = readFileSync(join(__dirname, "../../../../tests/eval-datasets/tool-choice-v2.jsonl"), "utf8").trim().split("\n")
    .map((line) => JSON.parse(line)).filter((_row, index) => index % 2 === 0);
  const out: unknown[] = [];
  for (const row of rows) {
    const role = row.role as "planner" | "worker";
    const env = { scriptsBucket: bucket, spaceId: "s", tenantId: "t", agentId: "a", maxTier: 6 } as never;
    const conf = DEFAULT_NAELAO_AGENT.config.scripts.prebuilt;
    const surface = role === "planner"
      ? new ScriptToolSurface(env, conf, { plannerScope: "project", assistantRole: "project_assistant", role: "DEV_OPERATOR" })
      : new ScriptToolSurface(env, conf.filter((n) => !(UNIVERSAL_PLANNER_PREBUILTS as readonly string[]).includes(n)), { assistantRole: "worker", role: "DEV_OPERATOR" });
    let body: unknown;
    const fetcher = async (_u: unknown, init?: RequestInit) => { body = JSON.parse(String(init!.body));
      return Response.json({ choices: [{ message: { content: "{\"action\":\"answer\",\"text\":\"ok\"}" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }); };
    const reasoner = new GatewayReasoner({ apiKey: "", gateway: { openRouterApiKey: "x" }, ctx: { spaceId: "s", agentId: "a", model }, model, openRouterCapabilityEvidence: evidence, fetcher, messageLayout: "append_only", manifest: defaultManifest(role), planner: role === "planner" } as never);
    await reasoner.decide({ goal: framePlannerFirstGoal(row.input, { worker: role === "worker" }), level: "L4", sessionId: `ab-${row.id}`, snapshot: {}, candidates: [], availableOperations: surface.availableOperations(), operationGroups: surface.disclosureGroups(), activeCatalog: await surface.activeCatalog() } as never);
    out.push({ id: row.id, role, accepted: row.accepted_tools, body });
  }
  writeFileSync(process.env.OUT!, JSON.stringify(out));
});
