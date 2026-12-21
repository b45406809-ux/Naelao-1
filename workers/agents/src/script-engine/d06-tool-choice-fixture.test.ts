import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { composeSystemPrompt, decisionTools } from "./reasoner";
import { composeUniversalPrompt, defaultManifest } from "./prompt-assembly";

// D06.8.13 drift guard: tests/eval-datasets/tool-choice-prompt-v1.json must equal the production
// first-step prompt and decision tools built from source. Fails when reasoner.ts or prompt-assembly.ts
// changes them. Refresh after an intended change: UPDATE_TOOL_CHOICE_FIXTURE=1 npx vitest run <this file>.
const FIXTURE = join(__dirname, "../../../../tests/eval-datasets/tool-choice-prompt-v1.json");

/** Mirrors reasoner.ts: with a manifest the kernel is DECISION_INSTRUCTIONS (composeSystemPrompt with no business,
 * no founder directives and no catalog returns it verbatim), wrapped by composeUniversalPrompt. */
function productionFixtureFromSource() {
  const system = composeUniversalPrompt({
    manifest: defaultManifest("planner"),
    protocol: composeSystemPrompt(undefined),
  });
  const tools = decisionTools("z-ai/glm-5.3-flash").map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
  return { role: "planner", source: "workers/agents/src/script-engine/reasoner.ts + prompt-assembly.ts", system, tools };
}

describe("D06.8.13 production prompt fixture", () => {
  it("matches the production first-step prompt and decision tools built from source", () => {
    const fromSource = productionFixtureFromSource();
    if (process.env.UPDATE_TOOL_CHOICE_FIXTURE === "1") writeFileSync(FIXTURE, `${JSON.stringify(fromSource, null, 2)}\n`);
    expect(JSON.parse(readFileSync(FIXTURE, "utf8"))).toEqual(fromSource);
  });
});
