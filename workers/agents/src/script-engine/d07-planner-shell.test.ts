import { describe, expect, it } from "vitest";
import type { ScriptEngineEnv } from "./types.js";
import { ScriptToolSurface } from "./tool-surface.js";

// D07.8.6: a planner has no shell. Commands that write files or execute code (sort -o, awk system(),
// find -exec) must be routed to the refusal operation, never to a shell that could run them.
describe("planner shell write paths", () => {
  const env = { tenantId: "tenant", spaceId: "space", agentId: "agent", justBashEnabled: true } as unknown as ScriptEngineEnv;
  const planner = () => new ScriptToolSurface(env, ["code-exec", "goal-planner"], { plannerScope: "space" });

  it.each([
    "sort -o out.txt in.txt",
    "sort --output=out.txt in.txt",
    "awk 'BEGIN { system(\"touch x\") }'",
    "awk 'BEGIN { print \"x\" > \"out.txt\" }'",
    "find . -exec rm {} \;",
    "find . -delete",
    "tee out.txt",
  ])("refuses %s for planners", (command) => {
    expect(planner().resolveOperationAlias("Bash", { commands: command }).name).toBe("PlannerNoShell");
  });

  it("refuses a write smuggled through the Naelao coordination tool", async () => {
    const result = await planner().run("Naelao", { command: "workers list; sort -o out.txt in.txt" });
    expect(result.ok).toBe(false);
  });

  it("the refusal operation never runs a command", async () => {
    const result = await planner().run("PlannerNoShell", { commands: "sort -o out.txt in.txt" });
    expect(result.ok).toBe(false);
  });
});
