// D06.8.17 case (b), spec D06.4 row "OpenRouter returns 502 for 40 s → 2 retries, then
// interrupted-run card 'clears on its own'". Real path: runScriptLoop → GatewayReasoner.decide →
// the provider boundary (a fetcher stub replaying the recorded 502 envelope). The loop's give_up
// text is what the agent DO classifies and turns into the person's run-failed card, so the test
// reads the card's classification from that text, not from a hand-written string.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyFailure } from "@naelao/events";
import { GatewayReasoner } from "./reasoner.js";
import { runScriptLoop } from "./loop.js";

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

const recorded502 = JSON.parse(
  readFileSync(new URL("../../../../tests/fixtures/providers/openrouter/server-error-5xx.json", import.meta.url), "utf8"),
).response as { status: number; body: unknown };

afterEach(() => vi.restoreAllMocks());

function outage() {
  const calls: number[] = [];
  const fetcher = vi.fn(async () => {
    calls.push(calls.length);
    return new Response(JSON.stringify(recorded502.body), {
      status: recorded502.status,
      headers: { "content-type": "application/json" },
    });
  });
  // Retry waits are recorded and fired at once (the replay suite's approach): the outage's 40 s is
  // the sum of the recorded waits, not real sleeping.
  const waits: number[] = [];
  const realSetTimeout = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
    if ((ms ?? 0) >= 100) waits.push(ms ?? 0);
    return realSetTimeout(fn, 0);
  }) as typeof setTimeout);
  const reasoner = new GatewayReasoner({
    apiKey: "",
    gateway: { openRouterApiKey: "k" },
    fetcher: fetcher as unknown as typeof fetch,
    ctx: { spaceId: "s", model: GLM },
    model: GLM,
    openRouterCapabilityEvidence: EVIDENCE,
  } as never);
  // The provider is the only stub on the path; the tools must never run during an outage.
  const tools = {
    find: async () => [],
    availableOperations: () => [],
    disclosureGroups: () => [],
    activeCatalog: async () => "",
    resolveOperationAlias: (name: string, params: Record<string, unknown>) => ({ name, params }),
    run: async () => {
      throw new Error("no tool may run during a provider outage");
    },
  };
  return { reasoner, tools, fetcher, waits };
}

describe("D06.4 row: a 502 outage ends as an explanatory card, not a finished run", () => {
  it("the loop gives up after the two retries, reports no answer, and the card text clears on its own", async () => {
    const { reasoner, tools, fetcher, waits } = outage();
    const result = await runScriptLoop({} as never, tools as never, reasoner as never, [], { goal: "answer" });

    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(waits).toHaveLength(2);
    expect(result.answer).toBeUndefined();
    expect(result.result?.ok).toBe(false);
    expect(result.result?.error).toMatch(/reasoner gateway error 502/);

    // The card the person sees is the classifier's summary for the failure text the loop reports.
    const card = classifyFailure(result.result?.error);
    expect(card).toMatchObject({ kind: "rate_limited", clears_on_its_own: true, agent_actionable: false });
    expect(card.summary).toMatch(/temporarily unavailable/i);
    // A 502 is an upstream outage, not a request-count limit: the card must not say "too many requests".
    expect(card.summary).not.toMatch(/too many requests/i);
  });
});
