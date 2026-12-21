import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { composeSystemPrompt, decisionTools } from "./reasoner";
import { composeUniversalPrompt, defaultManifest } from "./prompt-assembly";

// D06.8.13 drift guard: tests/eval-datasets/tool-choice-prompt-v1.json must equal, for BOTH roles, the production
// first-step prompt and decision tools built from source. It fails when reasoner.ts or prompt-assembly.ts changes
// them for either role. Refresh after an intended change: UPDATE_TOOL_CHOICE_FIXTURE=1 npx vitest run <this file>.
const FIXTURE = join(__dirname, "../../../../tests/eval-datasets/tool-choice-prompt-v1.json");

/** Mirrors reasoner.ts: with a manifest the kernel is DECISION_INSTRUCTIONS (composeSystemPrompt with no business,
 * no founder directives and no catalog returns it verbatim), wrapped by composeUniversalPrompt. The role only changes
 * the agent_archetype layer ("Role: <role>"); the decision tools are the same for both roles. */
function productionFixtureFromSource(role: "planner" | "worker") {
  const system = composeUniversalPrompt({
    manifest: defaultManifest(role),
    protocol: composeSystemPrompt(undefined),
  });
  const tools = decisionTools("z-ai/glm-5.3-flash").map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
  return { role, source: "workers/agents/src/script-engine/reasoner.ts + prompt-assembly.ts", system, tools };
}

function fixtureFromSource() {
  return { planner: productionFixtureFromSource("planner"), worker: productionFixtureFromSource("worker") };
}

describe("D06.8.13 production prompt fixture", () => {
  it("matches the planner and worker first-step prompts and decision tools built from source", () => {
    const fromSource = fixtureFromSource();
    if (process.env.UPDATE_TOOL_CHOICE_FIXTURE === "1") writeFileSync(FIXTURE, `${JSON.stringify(fromSource, null, 2)}\n`);
    expect(JSON.parse(readFileSync(FIXTURE, "utf8"))).toEqual(fromSource);
  });

  it("the planner and worker fixtures differ only in the role layer, so a drift in either source is caught separately", () => {
    const { planner, worker } = fixtureFromSource();
    expect(planner.system).toContain("Role: planner");
    expect(worker.system).toContain("Role: worker");
    expect(planner.system.replace("Role: planner", "Role: worker")).toBe(worker.system);
    expect(planner.tools).toEqual(worker.tools);
  });
});
