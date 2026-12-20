import { describe, expect, it } from "vitest";
import { GatewayReasoner, decisionFromReasoningText } from "./reasoner.js";

const model = "openrouter/z-ai/glm-5.3-flash";
const evidence = {
  id: "z-ai/glm-5.3-flash", model, name: "GLM", contextLength: 1_000_000, promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"], catalogObservedAt: new Date().toISOString(),
};
const reply = (content: string, reasoning?: string) => Response.json({
  choices: [{ message: { content, ...(reasoning ? { reasoning } : {}) }, finish_reason: "stop" }],
  usage: { prompt_tokens: 3, completion_tokens: 2 },
});

function make(replies: Array<{ content: string; reasoning?: string }>) {
  const bodies: Array<Record<string, any>> = [];
  const fetcher = (async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    const next = replies[bodies.length - 1] ?? { content: "" };
    return reply(next.content, next.reasoning);
  }) as unknown as typeof fetch;
  const reasoner = new GatewayReasoner({
    apiKey: "", gateway: { accountId: "a", gatewayId: "g", openRouterApiKey: "k" }, ctx: { spaceId: "s", agentId: "a", model }, model,
    fetcher, openRouterCapabilityEvidence: evidence,
  });
  return { reasoner, bodies };
}
const input = { goal: "open example.com", level: "L3", snapshot: {}, candidates: [], availableOperations: [] } as never;

describe("reasoning-only replies", () => {
  it("takes a non-terminal decision the model wrote in its reasoning", () => {
    expect(decisionFromReasoningText('I should navigate. {"action":"run","name":"browser.navigate","params":{"url":"https://example.com"}} then read it.'))
      .toMatchObject({ action: "run", name: "browser.navigate" });
  });

  it("never takes a final answer or give-up from reasoning", () => {
    expect(decisionFromReasoningText('Draft: {"action":"answer","text":"secret plan"}')).toBeNull();
    expect(decisionFromReasoningText('{"action":"give_up","reason":"x"}')).toBeNull();
    expect(decisionFromReasoningText("no json here {")).toBeNull();
  });

  it("uses the last decision when the reasoning holds several", () => {
    const text = '{"action":"run","name":"web.search","params":{"q":"a"}} no, better {"action":"run","name":"browser.navigate","params":{"url":"https://example.com"}}';
    expect(decisionFromReasoningText(text)).toMatchObject({ name: "browser.navigate" });
  });

  it("a reasoning-only reply with a decision in it needs no retry", async () => {
    const { reasoner, bodies } = make([{ content: "", reasoning: 'Plan: {"action":"run","name":"browser.navigate","params":{"url":"https://example.com"}}' }]);
    expect(await reasoner.decide(input)).toMatchObject({ action: "run", name: "browser.navigate" });
    expect(bodies).toHaveLength(1);
  });

  it("the repair retry shows the model the end of its own reasoning", async () => {
    const { reasoner, bodies } = make([
      { content: "", reasoning: "I need to open the page with the browser first." },
      { content: '{"action":"run","name":"browser.navigate","params":{"url":"https://example.com"}}' },
    ]);
    expect(await reasoner.decide(input)).toMatchObject({ action: "run", name: "browser.navigate" });
    expect(bodies).toHaveLength(2);
    const assistant = bodies[1]!.messages.find((m: { role: string }) => m.role === "assistant");
    expect(String(assistant?.content)).toContain("open the page with the browser first");
  });

  it("still gives up honestly when the retry is reasoning only too", async () => {
    const { reasoner } = make([{ content: "", reasoning: "thinking" }, { content: "", reasoning: "more thinking" }]);
    expect(await reasoner.decide(input)).toEqual({ action: "give_up", reason: "model returned no decision (its output was reasoning only)" });
  });
});
