// Spec §10 D06.4 failure table, deterministic (T0) rows not covered by the recorded-fixture
// replay suite: 50 parallel tool calls, and a `naelao:` prefix used to dodge the action gate.
import { describe, expect, it, vi } from "vitest";
import { coerceDecision, coerceOperationToolCall, decisionFromToolCall, GatewayReasoner } from "./reasoner.js";

const GLM = "openrouter/z-ai/glm-5.3-flash";
const EVIDENCE = {
  id: "z-ai/glm-5.3-flash", model: GLM, name: "GLM", contextLength: 1_000_000,
  promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
  catalogObservedAt: new Date().toISOString(),
} as never;

function reasonerReturning(body: unknown) {
  const fetcher = vi.fn(async () => Response.json(body));
  const reasoner = new GatewayReasoner({
    apiKey: "", gateway: { openRouterApiKey: "k" }, fetcher: fetcher as unknown as typeof fetch,
    ctx: { spaceId: "s", model: GLM }, model: GLM, openRouterCapabilityEvidence: EVIDENCE,
  } as never);
  return { reasoner, fetcher };
}
const decide = (r: GatewayReasoner) =>
  r.decide({ goal: "g", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);

describe("D06.4: model returns 50 parallel tool calls", () => {
  it("acts on the first call only; the other 49 are not executed", async () => {
    const calls = Array.from({ length: 50 }, (_, i) => ({
      id: `call-${i}`, type: "function",
      function: { name: "run", arguments: JSON.stringify({ name: `files.read_${i}`, params: { i } }) },
    }));
    const { reasoner, fetcher } = reasonerReturning({
      choices: [{ message: { role: "assistant", content: null, tool_calls: calls } }],
      usage: { prompt_tokens: 3, completion_tokens: 2 },
    });
    const decision = await decide(reasoner);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(decision).toEqual({ action: "run", name: "files.read_0", params: { i: 0 } });
  });

  it("tells the model on the next turn that 49 calls were ignored, once", async () => {
    const calls = Array.from({ length: 50 }, (_, i) => ({
      id: `call-${i}`, type: "function",
      function: { name: "run", arguments: JSON.stringify({ name: `files.read_${i}`, params: {} }) },
    }));
    const replies = [
      { choices: [{ message: { role: "assistant", content: null, tool_calls: calls } }], usage: { prompt_tokens: 3, completion_tokens: 2 } },
      { choices: [{ message: { role: "assistant", content: null, tool_calls: [calls[1]] } }], usage: { prompt_tokens: 3, completion_tokens: 2 } },
      { choices: [{ message: { role: "assistant", content: "done" } }], usage: { prompt_tokens: 3, completion_tokens: 2 } },
    ];
    const bodies: string[] = [];
    const fetcher = vi.fn(async (_u: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return Response.json(replies[bodies.length - 1]);
    });
    const reasoner = new GatewayReasoner({
      apiKey: "", gateway: { openRouterApiKey: "k" }, fetcher: fetcher as unknown as typeof fetch,
      ctx: { spaceId: "s", model: GLM }, model: GLM, openRouterCapabilityEvidence: EVIDENCE,
    } as never);
    await decide(reasoner);
    await decide(reasoner);
    await decide(reasoner);
    // The newest user message of each request; earlier turns stay in the replayed history.
    const latest = (body: string) => JSON.stringify((JSON.parse(body).messages as Array<{ content: unknown }>).at(-1)?.content);
    expect(latest(bodies[0]!)).not.toContain("tool_call_note");
    expect(latest(bodies[1]!)).toContain("50 tool calls; only the first ran and the other 49 were ignored");
    expect(latest(bodies[2]!)).not.toContain("tool_call_note");
  });
});

describe("D06.4: `naelao:` prefix used to dodge the gate", () => {
  // The gate matches the real op name, so every decision path must strip the prefix before the
  // decision leaves the reasoner; a raw prefixed name never reaches the gate as a different op.
  it("strips the prefix on the native tool call, the run wrapper and both prose shapes", () => {
    expect(coerceOperationToolCall({ name: "naelao:mail.send", arguments: { to: "x" } }))
      .toMatchObject({ action: "run", name: "mail.send" });
    expect(decisionFromToolCall({ name: "run", arguments: { name: "naelao:mail.send", params: {} } } as never))
      .toMatchObject({ action: "run", name: "mail.send" });
    expect(coerceDecision({ action: "run", name: "naelao:mail.send", params: {} }))
      .toMatchObject({ action: "run", name: "mail.send" });
    expect(coerceDecision({ type: "function", name: "run", arguments: { name: "naelao:functions:mail.send", params: {} } }))
      .toMatchObject({ action: "run", name: "mail.send" });
  });

  it("strips it end to end through decide()", async () => {
    const { reasoner } = reasonerReturning({
      choices: [{ message: { role: "assistant", content: null, tool_calls: [
        { id: "c1", type: "function", function: { name: "naelao:mail.send", arguments: JSON.stringify({ to: "a@example.invalid" }) } },
      ] } }],
      usage: { prompt_tokens: 3, completion_tokens: 2 },
    });
    expect(await decide(reasoner)).toMatchObject({ action: "run", name: "mail.send" });
  });
});
