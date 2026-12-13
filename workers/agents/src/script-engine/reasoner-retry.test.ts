import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKING_MODEL } from "@naelao/billing-core";
import { GatewayReasoner, retryDelayMs } from "./reasoner.js";

const model = DEFAULT_WORKING_MODEL;
const evidence = {
  id: model.slice("openrouter/".length), model, name: "GLM", contextLength: 1_000_000,
  promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
  catalogObservedAt: new Date().toISOString(),
};

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("reasoner provider retry policy", () => {
  it.each([500, 502, 504])("retries transient HTTP %i with bounded jittered backoff", (status) => {
    expect(retryDelayMs(status, new Headers(), "upstream error", 0, 0)).toBe(500);
    expect(retryDelayMs(status, new Headers(), "upstream error", 0, 1)).toBe(1_500);
    expect(retryDelayMs(status, new Headers(), "upstream error", 1, 0.5)).toBe(2_000);
  });

  it("honors provider Retry-After and declines permanent daily quota and nonretryable statuses", () => {
    expect(retryDelayMs(429, new Headers({ "retry-after": "2" }), "rate limited", 0)).toBe(2_500);
    expect(retryDelayMs(503, new Headers(), "daily quota exceeded", 0)).toBeUndefined();
    expect(retryDelayMs(401, new Headers({ "retry-after": "1" }), "unauthorized", 0)).toBeUndefined();
    expect(retryDelayMs(400, new Headers(), "bad request", 0)).toBeUndefined();
  });

  it("rejects provider delays above the whole retry-wait ceiling", () => {
    expect(retryDelayMs(429, new Headers({ "retry-after": "36" }), "rate limited", 0)).toBeUndefined();
  });

  it("retries a transient 502 through the same admitted reasoner path, then accounts the successful response once", async () => {
    const waits: number[] = [];
    vi.spyOn(Math, "random").mockReturnValue(0);
    vi.stubGlobal("setTimeout", ((callback: () => void, delay = 0) => {
      waits.push(delay);
      queueMicrotask(callback);
      return 0;
    }) as unknown as typeof setTimeout);
    const usage = { prompt_tokens: 12, completion_tokens: 3 };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response("upstream error", { status: 502 }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "done" }, finish_reason: "stop" }], usage }));
    const reserveInferenceCost = vi.fn(async () => true);
    const inferenceCompleted = vi.fn(async () => undefined);
    const auditRequests: Array<{ idempotency?: { stepId: string; attempt: number }; body: string }> = [];
    const auditGate = async (request: { idempotency?: { stepId: string; attempt: number }; body: string }, dispatch: (lockedBody?: string) => Promise<Response>) => {
      auditRequests.push(request);
      return dispatch(request.body);
    };
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "synthetic-key" }, ctx: { spaceId: "space", agentId: "agent", model }, model,
      openRouterCapabilityEvidence: evidence, fetcher, reserveInferenceCost, inferenceCompleted,
      auditGate, auditRunId: "run-retry", auditIdempotent: true,
    });

    await expect(reasoner.decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never))
      .resolves.toMatchObject({ action: "answer", text: "done" });

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([500]);
    expect(reserveInferenceCost).toHaveBeenCalledOnce();
    expect(auditRequests.map(({ idempotency }) => idempotency)).toEqual([
      { stepId: "reasoner_decision#0", attempt: 1 },
      { stepId: "reasoner_decision#1", attempt: 1 },
    ]);
    expect(inferenceCompleted).toHaveBeenCalledOnce();
    expect(inferenceCompleted).toHaveBeenCalledWith({ input_tokens: 12, output_tokens: 3 });
  });

  it("stops after two retries when the gateway remains unavailable and records no failed usage", async () => {
    const waits: number[] = [];
    vi.spyOn(Math, "random").mockReturnValue(0);
    vi.stubGlobal("setTimeout", ((callback: () => void, delay = 0) => {
      waits.push(delay);
      queueMicrotask(callback);
      return 0;
    }) as unknown as typeof setTimeout);
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response("synthetic gateway unavailable", { status: 502 }))
      .mockResolvedValueOnce(new Response("synthetic gateway unavailable", { status: 502 }))
      .mockResolvedValueOnce(new Response("synthetic gateway unavailable", { status: 502 }));
    const reserveInferenceCost = vi.fn(async () => true);
    const inferenceCompleted = vi.fn(async () => undefined);
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "synthetic-key" }, ctx: { spaceId: "space", agentId: "agent", model }, model,
      openRouterCapabilityEvidence: evidence, fetcher, reserveInferenceCost, inferenceCompleted,
    });

    await expect(reasoner.decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never))
      .resolves.toMatchObject({ action: "give_up", reason: "reasoner gateway error 502: synthetic gateway unavailable" });

    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([500, 1_000]);
    expect(reserveInferenceCost).toHaveBeenCalledOnce();
    expect(inferenceCompleted).not.toHaveBeenCalled();
  });

  it("honors Retry-After on a transient rate limit and completes usage only for the successful response", async () => {
    const waits: number[] = [];
    vi.spyOn(Math, "random").mockReturnValue(0);
    vi.stubGlobal("setTimeout", ((callback: () => void, delay = 0) => {
      waits.push(delay);
      queueMicrotask(callback);
      return 0;
    }) as unknown as typeof setTimeout);
    const usage = { prompt_tokens: 7, completion_tokens: 2 };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response("rate limited", { status: 429, headers: { "retry-after": "1" } }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "done" }, finish_reason: "stop" }], usage }));
    const reserveInferenceCost = vi.fn(async () => true);
    const inferenceCompleted = vi.fn(async () => undefined);
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "synthetic-key" }, ctx: { spaceId: "space", agentId: "agent", model }, model,
      openRouterCapabilityEvidence: evidence, fetcher, reserveInferenceCost, inferenceCompleted,
    });

    await expect(reasoner.decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never))
      .resolves.toMatchObject({ action: "answer", text: "done" });

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([1_500]);
    expect(reserveInferenceCost).toHaveBeenCalledOnce();
    expect(inferenceCompleted).toHaveBeenCalledOnce();
    expect(inferenceCompleted).toHaveBeenCalledWith({ input_tokens: 7, output_tokens: 2 });
  });

  it("retries a network failure with bounded jitter before returning the synthetic response", async () => {
    const waits: number[] = [];
    vi.spyOn(Math, "random").mockReturnValue(0);
    vi.stubGlobal("setTimeout", ((callback: () => void, delay = 0) => {
      waits.push(delay);
      queueMicrotask(callback);
      return 0;
    }) as unknown as typeof setTimeout);
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new Error("synthetic socket reset"))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1 } }));
    const reserveInferenceCost = vi.fn(async () => true);
    const inferenceCompleted = vi.fn(async () => undefined);
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "synthetic-key" }, ctx: { spaceId: "space", agentId: "agent", model }, model,
      openRouterCapabilityEvidence: evidence, fetcher, reserveInferenceCost, inferenceCompleted,
    });

    await expect(reasoner.decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never))
      .resolves.toMatchObject({ action: "answer", text: "done" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(waits).toEqual([500]);
    expect(reserveInferenceCost).toHaveBeenCalledOnce();
    expect(inferenceCompleted).toHaveBeenCalledOnce();
    expect(inferenceCompleted).toHaveBeenCalledWith({ input_tokens: 2, output_tokens: 1 });
  });

  it("keeps partial streamed text and makes one non-stream retry after an SSE error frame", async () => {
    const deltas: unknown[] = [];
    const streamingModes: boolean[] = [];
    const firstStream = [
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "answer", arguments: '{"text":"partial answer"' } }] } }] },
      { error: { message: "synthetic upstream stream cut" } },
    ].map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { stream?: boolean };
      streamingModes.push(body.stream === true);
      if (body.stream) return new Response(firstStream, { headers: { "content-type": "text/event-stream" } });
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ action: "answer", text: "complete answer" }) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 8, completion_tokens: 3 },
      });
    });
    const reserveInferenceCost = vi.fn(async () => true);
    const inferenceCompleted = vi.fn(async () => undefined);
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "synthetic-key" }, ctx: { spaceId: "space", agentId: "agent", model }, model,
      openRouterCapabilityEvidence: evidence, fetcher, reserveInferenceCost, inferenceCompleted,
    });

    await expect(reasoner.decide({
      goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [],
      onDelta: (delta) => { deltas.push(delta); },
    } as never)).resolves.toEqual({ action: "answer", text: "complete answer" });

    expect(deltas).toContainEqual({ answer: "partial answer" });
    expect(streamingModes).toEqual([true, false]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(reserveInferenceCost).toHaveBeenCalledTimes(2);
    expect(inferenceCompleted).toHaveBeenCalledOnce();
    expect(inferenceCompleted).toHaveBeenCalledWith({ input_tokens: 8, output_tokens: 3 });
  });

  it("retries a cut response body and records usage only for the complete retry", async () => {
    const deltas: unknown[] = [];
    const streamingModes: boolean[] = [];
    const partialFrame = `data: ${JSON.stringify({ choices: [{ delta: { content: '{"action":"answer"' } }] })}\n\n`;
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { stream?: boolean };
      streamingModes.push(body.stream === true);
      if (body.stream) {
        let sent = false;
        return new Response(new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!sent) {
              sent = true;
              controller.enqueue(new TextEncoder().encode(partialFrame));
            } else controller.error(new Error("synthetic transport interruption"));
          },
        }), { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ action: "answer", text: "complete answer" }) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 9, completion_tokens: 2 },
      });
    });
    const reserveInferenceCost = vi.fn(async () => true);
    const inferenceCompleted = vi.fn(async () => undefined);
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "synthetic-key" }, ctx: { spaceId: "space", agentId: "agent", model }, model,
      openRouterCapabilityEvidence: evidence, fetcher, reserveInferenceCost, inferenceCompleted,
    });

    await expect(reasoner.decide({
      goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [],
      onDelta: (delta) => { deltas.push(delta); },
    } as never)).resolves.toEqual({ action: "answer", text: "complete answer" });

    expect(deltas).toContainEqual({ answer: '{"action":"answer"' });
    expect(streamingModes).toEqual([true, false]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(reserveInferenceCost).toHaveBeenCalledTimes(2);
    expect(inferenceCompleted).toHaveBeenCalledOnce();
    expect(inferenceCompleted).toHaveBeenCalledWith({ input_tokens: 9, output_tokens: 2 });
  });
});
