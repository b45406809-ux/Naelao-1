import { describe, expect, it } from "vitest";
import { GatewayReasoner } from "./reasoner.js";
import { preparePerception } from "./perception.js";
import { runScriptLoop } from "./loop.js";

const model = "openrouter/z-ai/glm-5.3-flash";
const evidence = (supportedParameters: string[]) => ({
  id: "z-ai/glm-5.3-flash", model, name: "GLM", contextLength: 1_000_000, promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters, catalogObservedAt: new Date().toISOString(),
});
const reply = (content: string) => Response.json({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2 } });

function make(replies: string[], supported = ["tools", "response_format"], reserve?: () => Promise<boolean>) {
  const bodies: Array<Record<string, any>> = [];
  const fetcher = (async (_url: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return reply(replies[bodies.length - 1] ?? "");
  }) as unknown as typeof fetch;
  const reasoner = new GatewayReasoner({
    apiKey: "", gateway: { accountId: "a", gatewayId: "g", openRouterApiKey: "k" }, ctx: { spaceId: "s", agentId: "a", model }, model,
    fetcher, openRouterCapabilityEvidence: evidence(supported), ...(reserve ? { reserveInferenceCost: reserve } : {}),
  });
  return { reasoner, bodies };
}
const input = { goal: "say hi", level: "L3", snapshot: {}, candidates: [], availableOperations: [] } as never;

describe("reasoner unusable-reply repair", () => {
  it("empty reply -> one repair retry (response_format when supported) -> JSON decision accepted", async () => {
    const { reasoner, bodies } = make(["", '{"action":"answer","text":"hello"}']);
    const decision = await reasoner.decide(input);
    expect(decision).toEqual({ action: "answer", text: "hello" });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]!.response_format).toBeUndefined();
    expect(bodies[1]!.response_format).toEqual({ type: "json_object" });
    expect(JSON.stringify(bodies[1]!.messages.at(-1))).toContain("ONLY the JSON decision object");
  });

  it("skips response_format when the catalog does not declare support", async () => {
    const { reasoner, bodies } = make(['{"action":"ans', '{"action":"answer","text":"ok"}'], ["tools"]);
    expect(await reasoner.decide(input)).toEqual({ action: "answer", text: "ok" });
    expect(bodies[1]!.response_format).toBeUndefined();
  });

  it("repair reply in plain prose becomes the final answer; two unusable replies give up after exactly one retry; retry is admitted", async () => {
    const prose = make(["", "Hi, here is your answer."]);
    expect(await prose.reasoner.decide(input)).toEqual({ action: "answer", text: "Hi, here is your answer." });
    let reservations = 0;
    const bad = make(["", ""], ["tools"], async () => { reservations++; return true; });
    const decision = await bad.reasoner.decide(input);
    expect(decision.action).toBe("give_up");
    expect(bad.bodies).toHaveLength(2);
    expect(reservations).toBe(2);
    let n = 0;
    const capped = make(["", '{"action":"answer","text":"x"}'], ["tools"], async () => ++n < 2);
    expect((await capped.reasoner.decide(input)).action).toBe("give_up");
    expect(capped.bodies).toHaveLength(1);
  });

  it("plain prose on the first reply is already a final answer without a retry", async () => {
    const { reasoner, bodies } = make(["Just prose."]);
    expect(await reasoner.decide(input)).toEqual({ action: "answer", text: "Just prose." });
    expect(bodies).toHaveLength(1);
  });
});

describe("malformed platform CLI command is an observation", () => {
  const bad = { name: "Bash", params: { command: "naelao project agents" , commands: undefined }, ok: false, output: undefined, error: "usage: x" };
  it("preparePerception does not throw on a malformed command step", () => {
    expect(() => preparePerception([{ ...bad, params: { command: "naelao worker" } } as never])).not.toThrow();
    expect(() => preparePerception([{ ...bad, params: { command: "naelao project agents bogus" } } as never])).not.toThrow();
  });

  it("loop returns the usage error to the model and continues to a final answer", async () => {
    const tools = {
      find: async () => [], availableOperations: () => [], disclosureGroups: () => [], activeCatalog: async () => [],
      resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
      run: async () => ({ ok: false, error: "usage: naelao project agents list|consult|delegate or naelao worker <worker_id> <operation>", tier: 2, duration_ms: 1, tokens_used: 0 }),
    };
    const seen: unknown[] = [];
    let call = 0;
    const reasoner = { decide: async (i: { priorSteps?: never[] }) => {
      seen.push(preparePerception(i.priorSteps ?? []).steps.length);
      return call++ === 0
        ? { action: "run", name: "Bash", params: { command: "naelao project agents bogus" } }
        : { action: "answer", text: "done" };
    } };
    const result = await runScriptLoop({} as never, tools as never, reasoner as never, [], { goal: "x" });
    expect(result.answer ?? result.result?.output ?? JSON.stringify(result)).toContain("done");
    expect(call).toBe(2);
  });
});
