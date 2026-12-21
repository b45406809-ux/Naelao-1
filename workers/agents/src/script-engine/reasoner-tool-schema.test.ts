import { describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKING_MODEL } from "@naelao/billing-core";
import { estimateTextTokens } from "@naelao/agent-sdk";
import { decisionTools, GatewayReasoner } from "./reasoner.js";

const plannerOperations = ["Read", "Glob", "Grep", "Delegate", "Naelao", "Discover", "ui.render"];
const workerOperations = [...plannerOperations, "Bash", "Edit"];
const names = (operations: string[]) => decisionTools(DEFAULT_WORKING_MODEL, operations).map(tool => tool.name);

describe("D06.M2.2 role-specific tool schemas", () => {
  it("advertises planner read/coordination tools and worker shell/edit tools", () => {
    expect(names(plannerOperations)).toEqual(["AskUser", "Read", "Glob", "Grep", "Delegate", "Naelao", "Show", "Discover"]);
    expect(names(plannerOperations)).not.toContain("Bash");
    expect(names(plannerOperations)).not.toContain("Edit");
    expect(names(workerOperations)).toEqual(["Bash", "AskUser", "Read", "Edit", "Glob", "Grep", "Delegate", "Naelao", "Show", "Discover"]);
  });

  // The budget was 900 before the D06.8.13 descriptions (worker schema ~893). Those descriptions say when to use and not
  // use each tool, which the tool-choice bench measured as needed; the worker schema is now ~1043 estimated tokens.
  it("keeps each role schema under the 1100-token estimate", () => {
    expect(estimateTextTokens(JSON.stringify(decisionTools(DEFAULT_WORKING_MODEL, plannerOperations)))).toBeLessThanOrEqual(1100);
    expect(estimateTextTokens(JSON.stringify(decisionTools(DEFAULT_WORKING_MODEL, workerOperations)))).toBeLessThanOrEqual(1100);
  });

  it("keeps the tool bytes stable across steps even if the operation list changes", async () => {
    const schemas: string[] = [];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      schemas.push(JSON.stringify((JSON.parse(String(init?.body)) as { tools: unknown[] }).tools));
      return Response.json({ choices: [{ message: { content: JSON.stringify({ action: "answer", text: "ok" }) }, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1 } });
    });
    const reasoner = new GatewayReasoner({ apiKey: "", gateway: { openRouterApiKey: "test-only" }, ctx: { spaceId: "space", agentId: "agent", model: DEFAULT_WORKING_MODEL }, model: DEFAULT_WORKING_MODEL, openRouterCapabilityEvidence: {
      id: DEFAULT_WORKING_MODEL.slice("openrouter/".length), model: DEFAULT_WORKING_MODEL, name: "GLM", contextLength: 1_000_000,
      promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7, inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"], catalogObservedAt: new Date().toISOString(),
    }, fetcher });
    const step = (availableOperations: string[]) => reasoner.decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations } as never);
    await step(plannerOperations);
    await step(workerOperations);
    expect(schemas).toHaveLength(2);
    expect(schemas[0]).toBe(schemas[1]);
  });

  it("includes each operation name once across the serialized system and user request", async () => {
    let serialized = "";
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      serialized = String(init?.body);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ action: "answer", text: "ok" }) }, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1 } });
    });
    const reasoner = new GatewayReasoner({ apiKey: "", gateway: { openRouterApiKey: "test-only" }, ctx: { spaceId: "space", agentId: "agent", model: DEFAULT_WORKING_MODEL }, model: DEFAULT_WORKING_MODEL, openRouterCapabilityEvidence: {
      id: DEFAULT_WORKING_MODEL.slice("openrouter/".length), model: DEFAULT_WORKING_MODEL, name: "GLM", contextLength: 1_000_000,
      promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7, inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"], catalogObservedAt: new Date().toISOString(),
    }, fetcher });
    await reasoner.decide({ goal: "inspect", level: "L2", snapshot: {}, candidates: [], availableOperations: plannerOperations, operationGroups: [{ script: "custom", description: "Custom capability", operations: ["custom.operation"] }], activeCatalog: "Use Discover to find capability details." } as never);
    expect(serialized.match(/custom\.operation/g)).toHaveLength(1);
  });
});
