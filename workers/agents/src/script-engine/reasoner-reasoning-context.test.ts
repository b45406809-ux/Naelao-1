import { describe, expect, it, vi } from "vitest";
import { GatewayReasoner } from "./reasoner.js";

const model = "openrouter/z-ai/glm-5.3-flash";
const evidence = {
  id: "z-ai/glm-5.3-flash", model, name: "GLM", contextLength: 1_000_000,
  promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
  catalogObservedAt: new Date().toISOString(),
} as never;
const input = { goal: "inspect and report", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never;

describe("OpenRouter reasoning metadata continuity", () => {
  it("replays the opaque assistant reasoning/tool message on the next reasoner turn", async () => {
    const details = [{ type: "reasoning.encrypted", data: "opaque-provider-block", id: "r1", index: 0 }];
    const firstAssistantMessage = {
      role: "assistant",
      content: null,
      reasoning_details: details,
      tool_calls: [{ id: "call-1", type: "function", function: { name: "Bash", arguments: JSON.stringify({ command: "true" }) } }],
    };
    const responses = [
      { choices: [{ message: firstAssistantMessage }], usage: { prompt_tokens: 3, completion_tokens: 2 } },
      { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ type: "function", function: { name: "answer", arguments: JSON.stringify({ text: "done" }) } }] } }], usage: { prompt_tokens: 3, completion_tokens: 2 } },
    ];
    const fetcher = vi.fn(async () => Response.json(responses[fetcher.mock.calls.length - 1]));
    // D06.8.11: this test pins provider-turn replay, which only the append-only layout does.
    const reasoner = new GatewayReasoner({
      apiKey: "",
      gateway: { openRouterApiKey: "test-key" },
      ctx: { spaceId: "space", agentId: "bot", model },
      model,
      openRouterCapabilityEvidence: evidence,
      messageLayout: "append_only",
      fetcher: fetcher as unknown as typeof fetch,
    } as never);

    await expect(reasoner.decide(input)).resolves.toMatchObject({ action: "run", name: "Bash" });
    await expect(reasoner.decide({
      ...input,
      priorSteps: [{ name: "Bash", params: { command: "true" }, ok: true, output: "command completed" }],
    })).resolves.toEqual({ action: "answer", text: "done" });

    const secondRequest = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    const messages = secondRequest.messages as Array<Record<string, unknown>>;
    const assistantIndex = messages.findIndex((message, index) => index > 0 && message.role === "assistant");
    expect(messages[assistantIndex]).toEqual(firstAssistantMessage);
    expect(messages[assistantIndex + 1]).toMatchObject({ role: "tool", tool_call_id: "call-1" });
    expect(JSON.parse(String(messages[assistantIndex + 1]?.content))).toMatchObject({ status: "completed", result_in_following_user_message: true });
    expect(messages.at(-1)?.role).toBe("user");
    expect(JSON.stringify(messages)).toContain("opaque-provider-block");
    expect(reasoner.lastThinking).toBeUndefined();
  });

  it("does not replay an unexecuted parallel tool call as though it completed", async () => {
    const firstAssistantMessage = {
      role: "assistant",
      content: null,
      reasoning_details: [{ type: "reasoning.encrypted", data: "opaque-provider-block", id: "r1", index: 0 }],
      tool_calls: [
        { id: "call-bash", type: "function", function: { name: "Bash", arguments: JSON.stringify({ command: "true" }) } },
        { id: "call-read", type: "function", function: { name: "Read", arguments: JSON.stringify({ path: "notes.md" }) } },
      ],
    };
    const responses = [
      { choices: [{ message: firstAssistantMessage }], usage: { prompt_tokens: 3, completion_tokens: 2 } },
      { choices: [{ message: { role: "assistant", content: null, tool_calls: [{ type: "function", function: { name: "answer", arguments: JSON.stringify({ text: "done" }) } }] } }], usage: { prompt_tokens: 3, completion_tokens: 2 } },
    ];
    const fetcher = vi.fn(async () => Response.json(responses[fetcher.mock.calls.length - 1]));
    const reasoner = new GatewayReasoner({
      apiKey: "",
      gateway: { openRouterApiKey: "test-key" },
      ctx: { spaceId: "space", agentId: "bot", model },
      model,
      openRouterCapabilityEvidence: evidence,
      fetcher: fetcher as unknown as typeof fetch,
    } as never);

    await expect(reasoner.decide(input)).resolves.toMatchObject({ action: "run", name: "Bash" });
    await expect(reasoner.decide({
      ...input,
      priorSteps: [
        { name: "Bash", params: { command: "true" }, ok: true, output: "command completed" },
      ],
    })).resolves.toEqual({ action: "answer", text: "done" });

    const secondRequest = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    const messages = secondRequest.messages as Array<Record<string, unknown>>;
    expect(messages.some((message) => message.role === "tool" && message.tool_call_id === "call-read")).toBe(false);
    expect(messages.some((message) => message.role === "assistant" && Array.isArray(message.tool_calls))).toBe(false);
  });
});
