// D06-B5 fault-injection replay (spec §10 D06.4): the recorded OpenRouter fixtures in
// tests/fixtures/providers/openrouter are replayed through GatewayReasoner.decide() and each
// failure shape must end the way the spec's failure table says.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayReasoner } from "./reasoner.js";
import { classifyFailure } from "@naelao/events";
import { buildConversationContext, conversationLimitsForWindow, renderConversationForReasoner } from "./conversation-context.js";

const GLM = "openrouter/z-ai/glm-5.3-flash";
const EVIDENCE = {
  id: "z-ai/glm-5.3-flash",
  model: GLM,
  name: "GLM",
  contextLength: 1_000_000,
  promptPriceUsdPerToken: 1e-7,
  completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"],
  outputModalities: ["text"],
  supportedParameters: ["tools"],
  catalogObservedAt: new Date().toISOString(),
} as never;

type Recorded = { status: number; headers?: Record<string, string>; body?: any; sse?: string[] };
const load = (name: string): Recorded =>
  JSON.parse(readFileSync(new URL(`../../../../tests/fixtures/providers/openrouter/${name}.json`, import.meta.url), "utf8")).response;
// Derived from normal.json: a reasoning model that spent its output budget thinking.
const reasoningOnly = (): Recorded => {
  const r = load("normal");
  r.body.choices[0].message = { role: "assistant", content: "", reasoning: "thinking ".repeat(2000) };
  return r;
};
const fixture = (name: string) => (name === "reasoning-only" ? reasoningOnly() : load(name));
const toResponse = (r: Recorded) =>
  r.sse
    ? new Response(r.sse.join(""), { status: r.status, headers: { "content-type": "text/event-stream" } })
    : new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json", ...(r.headers ?? {}) } });

async function replay(sequence: string[], streaming = false) {
  const streamedCalls: boolean[] = [];
  const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
    streamedCalls.push(Boolean(JSON.parse(String(init?.body)).stream));
    return toResponse(fixture(sequence[Math.min(streamedCalls.length - 1, sequence.length - 1)]!));
  });
  const reasoner = new GatewayReasoner({
    apiKey: "",
    gateway: { openRouterApiKey: "k" },
    fetcher: fetcher as unknown as typeof fetch,
    ctx: { spaceId: "s", model: GLM },
    model: GLM,
    openRouterCapabilityEvidence: EVIDENCE,
  } as never);
  // Retry waits are recorded and fired at once: no real sleeping, and no fake-timer clock that
  // can stall against the fixture I/O under load.
  const waits: number[] = [];
  const realSetTimeout = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
    if ((ms ?? 0) >= 100) waits.push(ms ?? 0);
    return realSetTimeout(fn, 0);
  }) as typeof setTimeout);
  const decision = (await reasoner.decide({
    goal: "answer",
    level: "L2",
    snapshot: {},
    candidates: [],
    availableOperations: [],
    ...(streaming ? { onDelta: () => undefined } : {}),
  } as never)) as { action: string; reason?: string; text?: string };
  return { decision, streamedCalls, waits };
}

afterEach(() => vi.restoreAllMocks());

describe("D06-B5 fault-injection replay", () => {
  it("persistent 5xx: two retries, then give_up naming the gateway error", async () => {
    const { decision, streamedCalls, waits } = await replay(["server-error-5xx"]);
    expect(streamedCalls).toHaveLength(3);
    expect(waits).toHaveLength(2);
    expect(decision.action).toBe("give_up");
    expect(decision.reason).toMatch(/reasoner gateway error 502/);
  });

  it("429 with retry-after: waits, retries once, then answers", async () => {
    const { decision, streamedCalls, waits } = await replay(["rate-limit-429", "normal"]);
    expect(streamedCalls).toHaveLength(2);
    expect(waits).toEqual([2_500]); // retry-after 2 s plus the deliberate 500 ms past the boundary
    expect(decision).toMatchObject({ action: "answer", text: "ok" });
  });

  it("a single 502 recovers on retry", async () => {
    const { decision, streamedCalls } = await replay(["server-error-5xx", "normal"]);
    expect(streamedCalls).toHaveLength(2);
    expect(decision).toMatchObject({ action: "answer", text: "ok" });
  });

  it("truncated stream: exactly one non-streamed retry", async () => {
    const { decision, streamedCalls } = await replay(["truncated-stream", "normal"], true);
    expect(streamedCalls).toEqual([true, false]);
    expect(decision.action).toBe("answer");
  });

  it("malformed tool JSON: one repair, then give_up", async () => {
    const { decision, streamedCalls } = await replay(["malformed-tool-json"]);
    expect(streamedCalls).toHaveLength(2);
    expect(decision.action).toBe("give_up");
    expect(decision.reason).toMatch(/unusable tool call/);
  });

  it("reasoning-only reply: one repair, then give_up with 'model returned no decision'", async () => {
    const { decision, streamedCalls } = await replay(["reasoning-only"]);
    expect(streamedCalls).toHaveLength(2);
    expect(decision.action).toBe("give_up");
    expect(decision.reason).toMatch(/^model returned no decision/);
  });
});

// D06.4 row "OpenRouter returns 502 for 40 s → 2 retries, then interrupted-run card 'clears on its
// own'". The gateway failure text must classify as a failure that clears on its own, or the card
// tells the person (and the next wake-up brief) that nothing will change.
describe("D06.4 row: a 502 outage ends as a card that clears on its own", () => {
  it("the give_up for a persistent 502 classifies as clears_on_its_own, agent_actionable false", async () => {
    const { decision } = await replay(["server-error-5xx"]);
    expect(decision.action).toBe("give_up");
    expect(classifyFailure(decision.reason, 502, "infrastructure")).toMatchObject({
      clears_on_its_own: true,
      agent_actionable: false,
    });
  });
});

// D06.4 row "Year-old chat with 100k messages, new message → conversation slice bounded; per-call
// input ≤ 20k tokens". Pure slice: 100k seeded messages through the same budget the DO uses for a
// 190k-token window (MODEL_CONTEXT_LIMIT_TOKENS), rendered the way the reasoner payload carries them.
describe("D06.4 row: a 100k-message chat stays under the per-call input ceiling", () => {
  it("bounds the rendered conversation block to 20k estimated tokens (190k window)", () => {
    const messages = Array.from({ length: 100_000 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 ? "assistant" : "user",
      content: `message ${i}: ${"the quarterly numbers were discussed in detail ".repeat(12)}`,
    }));
    const limits = conversationLimitsForWindow(190_000);
    const ctx = buildConversationContext(messages, "", limits);
    const rendered = JSON.stringify(renderConversationForReasoner(ctx));
    expect(ctx.compacted).toBe(true);
    expect(ctx.totalMessages).toBe(100_000);
    expect(ctx.recent.length).toBeLessThanOrEqual(limits.maxMessages);
    expect(Math.ceil(new TextEncoder().encode(rendered).length / 3.2)).toBeLessThanOrEqual(20_000);
  });

  // Worst case (D06.8.17 case (a), see docs/quality/components/D06/D06-B5-fault-injection-replay.md):
  // every message is long (about 5,000 characters) and the model window is 1,000,000 tokens, so the
  // recent budget is the largest the clamp gives. The rendered block must still be ≤ 20k tokens,
  // measured as ceil(UTF-8 bytes / 3.2) like the row above.
  it("worst case: long messages on a 1M window still render at most 20k estimated tokens", () => {
    const messages = Array.from({ length: 100_000 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 ? "assistant" : "user",
      content: `message ${i}: ${"the quarterly numbers were discussed in detail, with long supporting context. ".repeat(70)}`.slice(0, 5_000),
    }));
    const limits = conversationLimitsForWindow(1_000_000);
    const ctx = buildConversationContext(messages, "", limits);
    const rendered = JSON.stringify(renderConversationForReasoner(ctx));
    expect(ctx.compacted).toBe(true);
    expect(ctx.totalMessages).toBe(100_000);
    expect(Math.ceil(new TextEncoder().encode(rendered).length / 3.2)).toBeLessThanOrEqual(20_000);
  });

  // D06.8.17 case (a) follow-up (owner decision 2026-12-21): quotes and newlines escape to 2 bytes
  // inside the JSON payload, and CJK and emoji are 3 and 4 bytes. Each kind is checked at the lengths
  // that were worst before escape-aware sizing (10,481 quotes, 2,709 prose characters) and at the
  // per-message cap, on the 1M and 128k windows.
  const ESCAPE_KINDS: Record<string, (n: number) => string> = {
    quote: (n) => '"'.repeat(n),
    newline: (n) => "\n".repeat(n).slice(0, n),
    backslash: (n) => "\\".repeat(n),
    cjk: (n) => "季度数字详细讨论并附有长篇背景说明。".repeat(Math.ceil(n / 18)).slice(0, n),
    emoji: (n) => "😀".repeat(Math.ceil(n / 2)).slice(0, n),
  };
  const WORST_LENGTHS = [2_709, 10_481, 23_100, 46_200];
  for (const window of [1_000_000, 128_000]) {
    for (const [kind, make] of Object.entries(ESCAPE_KINDS)) {
      it(`worst case: ${kind} messages on a ${window} window render at most 20k estimated tokens`, () => {
        const limits = conversationLimitsForWindow(window);
        for (const length of [...WORST_LENGTHS, limits.maxMessageChars]) {
          const shared = make(length);
          const messages = Array.from({ length: 100_000 }, (_, i) => ({
            id: `m${i}`,
            role: i % 2 ? "assistant" : "user",
            content: `${i}:${shared}`,
          }));
          const ctx = buildConversationContext(messages, "", limits);
          const rendered = JSON.stringify(renderConversationForReasoner(ctx));
          expect(ctx.compacted, `${kind} length ${length}`).toBe(true);
          expect(Math.ceil(new TextEncoder().encode(rendered).length / 3.2), `${kind} length ${length}`).toBeLessThanOrEqual(20_000);
        }
      });
    }
  }
});
