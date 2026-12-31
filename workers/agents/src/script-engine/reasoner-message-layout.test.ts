import { describe, expect, it, vi } from "vitest";
import { GatewayReasoner } from "./reasoner.js";
import { MAX_REASONER_INPUT_TOKENS } from "./request-context-budget.js";

// D06.8.11 (leaf A7): REASONER_MESSAGE_LAYOUT gate. `append_only` sends static context + replayed
// assistant/tool pairs + one tail; `digest` sends every call as one user message with the full payload.
const GLM = "openrouter/z-ai/glm-5.3-flash";
const EVIDENCE = {
  id: "z-ai/glm-5.3-flash", model: GLM, name: "GLM", contextLength: 1_000_000,
  promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
  catalogObservedAt: new Date().toISOString(),
} as never;
const GOAL = "Read the three notes and report";

type Message = { role: string; content: unknown; tool_calls?: unknown; tool_call_id?: unknown };

function fakeProvider(bodies: string[]) {
  let call = 0;
  return vi.fn(async (_url: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body));
    call++;
    return Response.json({
      choices: [{ message: { role: "assistant", content: null, tool_calls: [{
        id: `call-${call}`, type: "function", function: { name: "run", arguments: JSON.stringify({ name: "files.read", params: { path: `n${call}` } }) },
      }] } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
  });
}

function reasonerFor(fetcher: ReturnType<typeof fakeProvider>, messageLayout?: string) {
  return new GatewayReasoner({
    apiKey: "", gateway: { openRouterApiKey: "k" }, fetcher: fetcher as unknown as typeof fetch,
    ctx: { spaceId: "s", model: GLM }, model: GLM, openRouterCapabilityEvidence: EVIDENCE,
    ...(messageLayout === undefined ? {} : { messageLayout }),
  } as never);
}

/** Runs `steps` decisions, each answered by a tool call, and returns the parsed request bodies. */
async function runSteps(reasoner: GatewayReasoner, bodies: string[], steps: number) {
  const priorSteps: Array<{ name: string; params: Record<string, unknown>; ok: boolean; output?: unknown }> = [];
  for (let step = 0; step < steps; step++) {
    const decision = await reasoner.decide({
      goal: GOAL, level: "L3", snapshot: {}, candidates: [],
      availableOperations: ["files.read"], priorSteps: [...priorSteps],
    } as never);
    expect(decision).toMatchObject({ action: "run", name: "files.read" });
    priorSteps.push({ name: "files.read", params: { path: `n${step + 1}` }, ok: true, output: `note ${step + 1} body` });
  }
  // The wire body leads with the system prompt; the layout under test is everything after it.
  return bodies.map(body => ({ messages: (JSON.parse(body) as { messages: Message[] }).messages.filter(message => message.role !== "system") }));
}

describe("D06.8.11 REASONER_MESSAGE_LAYOUT gate", () => {
  it("append_only: each call is [static context, replayed assistant/tool pairs, tail] across 3 steps", async () => {
    const bodies: string[] = [];
    const reasoner = reasonerFor(fakeProvider(bodies), "append_only");
    const [first, second, third] = await runSteps(reasoner, bodies, 3);

    // Observed shape (existing code, pinned by reasoner-cache-layout.test.ts): each call re-sends the
    // previous request's messages, which include that request's tail, then the previous assistant
    // turn and its tool result, then the new tail. See the report for the spec-vs-code difference.
    const roles = (request: { messages: Message[] }) => request.messages.map(message => message.role);
    expect(roles(first!)).toEqual(["user", "user"]);
    expect(roles(second!)).toEqual(["user", "user", "assistant", "tool", "user"]);
    expect(roles(third!)).toEqual(["user", "user", "assistant", "tool", "user", "assistant", "tool", "user"]);

    // The static context message carries the goal once; the tails do not repeat it.
    expect(String(first!.messages[0]!.content)).toContain(GOAL);
    expect(String(first!.messages.at(-1)!.content)).not.toContain(GOAL);
    expect(String(third!.messages.at(-1)!.content)).not.toContain(GOAL);
    // Request N+1 starts with request N's messages byte-for-byte (cache prefix).
    expect(second!.messages.slice(0, first!.messages.length)).toEqual(first!.messages);
    expect(third!.messages.slice(0, second!.messages.length - 1)).toEqual(second!.messages.slice(0, -1));
  });

  it("digest: every call is a single user message with the full payload and no replayed pairs", async () => {
    const bodies: string[] = [];
    const reasoner = reasonerFor(fakeProvider(bodies), "digest");
    const requests = await runSteps(reasoner, bodies, 3);

    for (const request of requests) {
      expect(request.messages).toHaveLength(1);
      expect(request.messages[0]!.role).toBe("user");
      expect(request.messages.some(message => message.role === "assistant" || message.role === "tool")).toBe(false);
      // The goal is in the same message as the steps so far, not in a separate static message.
      expect(String(request.messages[0]!.content)).toContain(GOAL);
    }
    // Later calls carry the earlier step outputs in their own payload, since nothing is replayed.
    expect(String(requests[2]!.messages[0]!.content)).toContain("note 1 body");
    expect(reasoner.transcriptCompactions).toBe(0);
  });

  it("an unknown layout value falls back to digest", async () => {
    const bodies: string[] = [];
    const requests = await runSteps(reasonerFor(fakeProvider(bodies), "appendd-typo"), bodies, 3);
    for (const request of requests) expect(request.messages).toHaveLength(1);
  });

  it("unset layout defaults to digest", async () => {
    const bodies: string[] = [];
    const requests = await runSteps(reasonerFor(fakeProvider(bodies)), bodies, 3);
    for (const request of requests) expect(request.messages).toHaveLength(1);
  });

  it("append_only keeps mid-run transcript compaction working", async () => {
    const bodies: string[] = [];
    const fetcher = fakeProvider(bodies);
    const reasoner = reasonerFor(fetcher, "append_only");
    const steps: Array<{ name: string; params: Record<string, unknown>; ok: boolean; output?: unknown }> = [];
    for (let step = 0; step < 140; step++) {
      const decision = await reasoner.decide({
        goal: "Read every file and report", level: "L3", snapshot: {}, candidates: [],
        availableOperations: ["files.read"], priorSteps: steps.slice(-3),
      } as never);
      expect(decision).toMatchObject({ action: "run", name: "files.read" });
      steps.push({ name: "files.read", params: { path: `f${step}` }, ok: true, output: `content ${step} `.repeat(400) });
    }
    expect(reasoner.transcriptCompactions).toBeGreaterThan(0);
    const limitBytes = Math.floor(MAX_REASONER_INPUT_TOKENS * 3.2) + "Read every file and report".length;
    for (const body of bodies) {
      const request = JSON.parse(body) as { messages: unknown; tools?: unknown };
      const bytes = new TextEncoder().encode(JSON.stringify(request.messages) + JSON.stringify(request.tools ?? [])).length;
      expect(bytes).toBeLessThanOrEqual(limitBytes * 1.05);
    }
    expect(bodies.some(body => body.includes("were compacted to fit the context window"))).toBe(true);
  });

  it("digest does not apply mid-run transcript compaction, because it never builds a transcript", async () => {
    const bodies: string[] = [];
    const reasoner = reasonerFor(fakeProvider(bodies), "digest");
    const steps: Array<{ name: string; params: Record<string, unknown>; ok: boolean; output?: unknown }> = [];
    for (let step = 0; step < 60; step++) {
      await reasoner.decide({
        goal: "Read every file and report", level: "L3", snapshot: {}, candidates: [],
        availableOperations: ["files.read"], priorSteps: steps.slice(-3),
      } as never);
      steps.push({ name: "files.read", params: { path: `f${step}` }, ok: true, output: `content ${step} `.repeat(400) });
    }
    expect(reasoner.transcriptCompactions).toBe(0);
    expect(bodies.some(body => body.includes("were compacted to fit the context window"))).toBe(false);
  });
});
