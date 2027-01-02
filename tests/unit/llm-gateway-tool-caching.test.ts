// Prompt-cache and tool wire shape for callLlm, which now talks to OpenRouter's OpenAI-compatible
// chat completions API directly. Tools go out as `{type:"function", function:{...}}` (OpenRouter
// does not take cache_control on tool definitions); the explicit cache breakpoint lives on the
// LAST system content part. Exercised through callLlm's REAL wire body.

import { describe, it, expect, vi, afterEach } from "vitest";
import { callLlm, resetLlmCircuitBreakers } from "../../packages/llm-gateway/src/gateway.js";
import type { LlmFunctionTool, LlmRequest } from "../../packages/llm-gateway/src/types.js";

const MODEL = "openrouter/z-ai/glm-5.3-flash";

function makeTool(name: string): LlmFunctionTool {
  return { name, description: "d", input_schema: { type: "object" } };
}

function fakeResponse(): Response {
  return new Response(
    JSON.stringify({ id: "x", choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
    { status: 200 }
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  resetLlmCircuitBreakers();
});

async function capture(request: LlmRequest): Promise<{ url: string; body: Record<string, any> }> {
  let captured: { url: string; body: Record<string, any> } | undefined;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    captured = { url: String(url), body: JSON.parse(String(init.body)) };
    return fakeResponse();
  }));
  await callLlm("test-key", request);
  return captured!;
}

describe("callLlm — OpenRouter wire body", () => {
  it("sends every tool as an OpenAI function tool, without cache_control", async () => {
    const { url, body } = await capture({
      model: MODEL,
      max_tokens: 100,
      messages: [{ role: "user", content: "hi" }],
      tools: [makeTool("a"), makeTool("b")],
    });
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(body.tools).toHaveLength(2);
    expect(body.tools[0]).toEqual({ type: "function", function: { name: "a", description: "d", parameters: { type: "object" } } });
    expect(JSON.stringify(body.tools)).not.toContain("cache_control");
  });

  it("no tools -> no tools field at all", async () => {
    const { body } = await capture({ model: MODEL, max_tokens: 100, messages: [{ role: "user", content: "hi" }] });
    expect(body.tools).toBeUndefined();
  });

  it("marks the last system block as the cache breakpoint and sends GLM cheapest-provider routing", async () => {
    const { body } = await capture({
      model: MODEL,
      max_tokens: 100,
      messages: [{ role: "user", content: "hi" }],
      system: [
        { type: "text", text: "first" },
        { type: "text", text: "second" },
      ],
    });
    expect(body.model).toBe("z-ai/glm-5.3-flash");
    expect(body.provider).toEqual({ sort: "price", require_parameters: true, quantizations: ["fp8", "fp16", "bf16", "unknown"], preferred_min_throughput: { p90: 50 }, preferred_max_latency: { p90: 3 }, data_collection: "deny", zdr: true });
    const system = body.messages[0].content as Array<{ cache_control?: unknown }>;
    expect(system[0]!.cache_control).toBeUndefined();
    expect(system[1]!.cache_control).toEqual({ type: "ephemeral" });
  });
});
