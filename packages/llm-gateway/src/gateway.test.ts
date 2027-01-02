import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LlmGatewayError,
  calculateTokenBudget,
  callLlm,
  moderateInput,
  moderateOutput,
  resetLlmCircuitBreakers,
  DEFAULT_LLM_MODEL,
  streamLlm,
} from "./gateway.js";
import type { LlmRequest } from "./types.js";
import { DEFAULT_WORKING_MODEL, GLM_5_3_FLASH_OPENROUTER_ID, OPENROUTER_CHEAPEST_PROVIDER_ROUTING } from "@naelao/billing-core";

afterEach(() => {
  resetLlmCircuitBreakers();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps the legacy gateway default aligned with billing-core", () => {
  expect(DEFAULT_LLM_MODEL).toBe(DEFAULT_WORKING_MODEL);
});

const request: LlmRequest = {
  model: DEFAULT_LLM_MODEL,
  max_tokens: 128,
  messages: [{ role: "user", content: "hello" }],
};

function openRouterOk(overrides: Record<string, unknown> = {}) {
  return {
    id: "resp-1",
    model: "z-ai/glm-5.3-flash",
    choices: [{ message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
    ...overrides,
  };
}

describe("LLM gateway (OpenRouter direct)", () => {
  it("rejects malformed request limits before making a provider request", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      callLlm("key", { ...request, max_tokens: 0 })
    ).rejects.toMatchObject({ code: "invalid_llm_request" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("requires an OpenRouter key and never calls a gateway", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(callLlm("", request)).rejects.toMatchObject({ code: "no_llm_credentials" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("posts to OpenRouter chat completions with cheapest-provider routing and the bare model id", async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json(openRouterOk()));
    vi.stubGlobal("fetch", fetch);
    const result = await callLlm("or-key", { ...request, model: DEFAULT_LLM_MODEL, system: "be brief" });
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://openrouter.ai/api/v1/chat/completions");
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer or-key");
    expect(headers.has("x-api-key")).toBe(false);
    expect(headers.has("cf-aig-authorization")).toBe(false);
    const body = JSON.parse(String(init?.body));
    expect(body.model).toBe(GLM_5_3_FLASH_OPENROUTER_ID);
    expect(body.provider).toEqual({ ...OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider, data_collection: "deny", zdr: true });
    expect(body.messages[0]).toMatchObject({ role: "system" });
    expect(result).toMatchObject({
      id: "resp-1",
      stop_reason: "end_turn",
      content: [{ type: "text", text: "hi" }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  });

  it("T0 (D06.8.4): sends the run id as session_id on every chat body, stable across calls in one run", async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json(openRouterOk()));
    vi.stubGlobal("fetch", fetch);
    const runRequest = { ...request, metadata: { session_id: "run-0123456789abcdef" } };
    await callLlm("or-key", runRequest);
    await callLlm("or-key", { ...runRequest, messages: [{ role: "user", content: "second turn" }] });
    const first = JSON.parse(String(fetch.mock.calls[0]![1]?.body));
    const second = JSON.parse(String(fetch.mock.calls[1]![1]?.body));
    expect(first.session_id).toBe("run-0123456789abcdef");
    expect(second.session_id).toBe(first.session_id);
  });

  it("T0 (D06.8.4): does not invent a session_id when the caller supplies no run id", async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json(openRouterOk()));
    vi.stubGlobal("fetch", fetch);
    await callLlm("or-key", request);
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).not.toHaveProperty("session_id");
  });

  it("translates tools, tool calls and tool results", async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json(
        openRouterOk({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [{ id: "call_1", type: "function", function: { name: "lookup", arguments: '{"q":"x"}' } }],
              },
              finish_reason: "tool_calls",
            },
          ],
        })
      )
    );
    vi.stubGlobal("fetch", fetch);
    const result = await callLlm("k", {
      ...request,
      tools: [{ name: "lookup", description: "d", input_schema: { type: "object" } }],
      messages: [
        { role: "user", content: "go" },
        { role: "assistant", content: [{ type: "tool_use", id: "call_0", name: "lookup", input: { q: "a" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "call_0", content: "found" }] },
      ],
    });
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(body.tools).toEqual([{ type: "function", function: { name: "lookup", description: "d", parameters: { type: "object" } } }]);
    expect(body.messages).toEqual([
      { role: "user", content: "go" },
      { role: "assistant", content: null, tool_calls: [{ id: "call_0", type: "function", function: { name: "lookup", arguments: '{"q":"a"}' } }] },
      { role: "tool", tool_call_id: "call_0", content: "found" },
    ]);
    expect(result.stop_reason).toBe("tool_use");
    expect(result.content).toEqual([{ type: "tool_use", id: "call_1", name: "lookup", input: { q: "x" } }]);
  });

  it("maps the native web search tool to the OpenRouter web plugin", async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json(
        openRouterOk({
          choices: [
            {
              message: {
                content: "answer",
                annotations: [{ type: "url_citation", url_citation: { title: "T", url: "https://e.test" } }],
              },
              finish_reason: "stop",
            },
          ],
        })
      )
    );
    vi.stubGlobal("fetch", fetch);
    const result = await callLlm("k", {
      ...request,
      tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }],
    });
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(body.tools).toBeUndefined();
    expect(body.plugins).toEqual([{ id: "web", max_results: 3 }]);
    expect(result.content).toContainEqual({
      type: "web_search_tool_result",
      web_search_results: [{ title: "T", url: "https://e.test" }],
    });
  });

  it("surfaces a 200 response carrying a provider error body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: { code: 400, message: "bad" } }))
    );
    await expect(callLlm("k", request)).rejects.toMatchObject({ status: 400 });
  });

  it("opens a failing circuit after repeated 503s", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => new Response("down", { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    for (let i = 0; i < 2; i++) {
      const failure = expect(callLlm("k", request)).rejects.toMatchObject({ status: 503 });
      await vi.runAllTimersAsync();
      await failure;
    }
    const callsBeforeOpenRejection = fetch.mock.calls.length;
    await expect(callLlm("k", request)).rejects.toMatchObject({ code: "circuit_open" });
    expect(fetch).toHaveBeenCalledTimes(callsBeforeOpenRejection);
  });

  it("parses streamed OpenAI-style SSE text, tool calls and usage across chunks", async () => {
    const events = [
      ": OPENROUTER PROCESSING",
      JSON.stringify({ id: "resp-stream", model: "z-ai/glm-5.3-flash", choices: [{ delta: { reasoning: "Reasoning123456" } }] }),
      JSON.stringify({ choices: [{ delta: { content: "ans" } }] }),
      JSON.stringify({ choices: [{ delta: { content: "wer" } }] }),
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "lookup", arguments: '{"q"' } }] } }] }),
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':"x"}' } }] }, finish_reason: "tool_calls" }] }),
      JSON.stringify({ choices: [], usage: { prompt_tokens: 4, completion_tokens: 2 } }),
      "[DONE]",
    ];
    const frames = events.map((e) => (e.startsWith(":") ? `${e}\r\n\r\n` : `data: ${e}\r\n\r\n`));
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of frames) {
          const bytes = encoder.encode(frame);
          controller.enqueue(bytes.slice(0, 7));
          controller.enqueue(bytes.slice(7));
        }
        controller.close();
      },
    });
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(stream));
    vi.stubGlobal("fetch", fetch);
    const chunks: string[] = [];
    const result = await streamLlm("key", request, (chunk) => chunks.push(chunk));
    expect(chunks).toEqual(["ans", "wer"]);
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(body.stream).toBe(true);
    expect(result.id).toBe("resp-stream");
    expect(result.stop_reason).toBe("tool_use");
    expect(result.content).toEqual([
      { type: "text", text: "answer" },
      { type: "tool_use", id: "c1", name: "lookup", input: { q: "x" } },
    ]);
    expect(result.usage).toMatchObject({ input_tokens: 4, output_tokens: 2, thinking_tokens: 4 });
  });

  it("surfaces provider SSE errors instead of returning an empty success", async () => {
    const body = 'data: {"error":{"code":502,"message":"busy"}}\n\n';
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body))
    );
    await expect(streamLlm("key", request, () => {})).rejects.toMatchObject({ status: 502 });
  });

  it("contains malformed budget input and limits moderation work", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const budget = calculateTokenBudget(
      "system",
      [{ role: "assistant", content: [{ type: "tool_use", input: circular }] }],
      "knowledge",
      -1
    );
    expect(budget.maxContextTokens).toBe(0);
    expect(budget.remainingForResponse).toBe(0);
    expect(moderateInput("x".repeat(1_000_001)).blocked).toBe(true);
    expect(moderateOutput("x".repeat(1_000_001), "system").flagged).toBe(true);
  });
});
