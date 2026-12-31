import { describe, expect, it, vi } from "vitest";
import { GatewayReasoner } from "./reasoner.js";
import { MAX_REASONER_INPUT_TOKENS } from "./request-context-budget.js";

const GLM = "openrouter/z-ai/glm-5.3-flash";
const EVIDENCE = {
  id: "z-ai/glm-5.3-flash", model: GLM, name: "GLM", contextLength: 1_000_000,
  promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
  catalogObservedAt: new Date().toISOString(),
} as never;

describe("mid-run transcript auto compaction", () => {
  it("keeps a long run of tool calls going instead of failing on the per-call ceiling", async () => {
    const bodies: string[] = [];
    let call = 0;
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body));
      call++;
      return Response.json({
        choices: [{ message: { role: "assistant", content: null, tool_calls: [{
          id: `call-${call}`, type: "function", function: { name: "run", arguments: JSON.stringify({ name: "files.read", params: { path: `f${call}` } }) },
        }] } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    });
    // D06.8.11: compaction belongs to the append-only transcript; digest builds none.
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "k" }, fetcher: fetcher as unknown as typeof fetch,
      ctx: { spaceId: "s", model: GLM }, model: GLM, openRouterCapabilityEvidence: EVIDENCE,
      messageLayout: "append_only",
    } as never);

    const steps: Array<{ name: string; params: Record<string, unknown>; ok: boolean; output?: unknown }> = [];
    for (let step = 0; step < 140; step++) {
      const decision = await reasoner.decide({
        goal: "Read every file and report", level: "L3", snapshot: {}, candidates: [],
        availableOperations: ["files.read"], priorSteps: steps.slice(-3),
      } as never);
      expect(decision).toMatchObject({ action: "run", name: "files.read" });
      // Each tool result is a few kilobytes, as a file read or web page would be.
      steps.push({ name: "files.read", params: { path: `f${step}` }, ok: true, output: `content ${step} `.repeat(400) });
    }

    expect(fetcher).toHaveBeenCalledTimes(140);
    expect(reasoner.transcriptCompactions).toBeGreaterThan(0);
    const limitBytes = Math.floor(MAX_REASONER_INPUT_TOKENS * 3.2) + "Read every file and report".length;
    for (const body of bodies) {
      const request = JSON.parse(body) as { messages: unknown; tools?: unknown };
      const bytes = new TextEncoder().encode(JSON.stringify(request.messages) + JSON.stringify(request.tools ?? [])).length;
      // The guard counts the tail payload before it is embedded as a JSON string, so escaping adds
      // a little on top; it is an estimate, never billing. Allow 5 percent for that.
      expect(bytes).toBeLessThanOrEqual(limitBytes * 1.05);
    }
    expect(bodies.some(body => body.includes("were compacted to fit the context window"))).toBe(true);
    // The goal survives every compaction.
    expect(bodies.at(-1)).toContain("Read every file and report");
  });

  it("still fails closed when the fixed prompt alone is too big on the first step", async () => {
    const fetcher = vi.fn();
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "k" }, fetcher: fetcher as unknown as typeof fetch,
      ctx: { spaceId: "s", model: GLM }, model: GLM, openRouterCapabilityEvidence: EVIDENCE,
      contextWindowTokens: 4_000,
    } as never);
    await expect(reasoner.decide({ goal: "x".repeat(40_000), level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never))
      .rejects.toThrow("reasoner_fixed_prompt_exceeds_context_budget");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
