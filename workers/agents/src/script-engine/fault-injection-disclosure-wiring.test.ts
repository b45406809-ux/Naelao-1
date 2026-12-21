// D06.8.17 case (c), spec D06.4 row "reduced disclosure auto-on above 60 operations". The existing
// fault-injection-disclosure.test.ts pins the mode flag; this one follows the real caller path:
// ScriptToolSurface.disclosureGroups() (what loop.ts passes as operationGroups) → GatewayReasoner.decide()
// → the request body the provider receives. The provider boundary is the only stub.
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayReasoner } from "./reasoner.js";

const SIZE = { current: 0 };
vi.mock("./prebuilt/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./prebuilt/index.js")>();
  return {
    ...actual,
    buildOperationMap: () => {
      const map = new Map();
      const prebuilt = { name: "synthetic-disclosure", description: "synthetic", requires_tier: 1, operations: {} };
      for (let i = 0; i < SIZE.current; i++) {
        map.set(`synthetic.op_${i}`, { op: { name: `synthetic.op_${i}`, description: "x" }, prebuilt });
      }
      return map;
    },
  };
});

const { ScriptToolSurface } = await import("./tool-surface.js");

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

afterEach(() => vi.restoreAllMocks());

/** One decide() call through the real reasoner, with the surface's groups exactly as loop.ts passes them. */
async function requestFor(count: number) {
  SIZE.current = count;
  const bucket = { list: vi.fn(async () => ({ objects: [], truncated: false })) } as unknown as R2Bucket;
  const surface = new ScriptToolSurface({ scriptsBucket: bucket, spaceId: "s", agentId: "a", tenantId: "t" } as never, ["synthetic-disclosure"]);
  const bodies: Array<Record<string, any>> = [];
  const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ choices: [{ message: { content: '{"action":"answer","text":"ok"}' }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
  });
  const reasoner = new GatewayReasoner({
    apiKey: "", gateway: { openRouterApiKey: "k" }, fetcher: fetcher as unknown as typeof fetch,
    ctx: { spaceId: "s", model: GLM }, model: GLM, openRouterCapabilityEvidence: EVIDENCE,
  } as never);
  await reasoner.decide({
    goal: "answer",
    level: "L2",
    snapshot: {},
    candidates: [],
    availableOperations: surface.availableOperations(),
    operationGroups: surface.disclosureGroups(),
  } as never);
  return JSON.stringify(bodies[0]);
}

describe("D06.4 row: reduced disclosure reaches the provider request on its own", () => {
  it("61 operations: the request lists no per-operation names, only the tools search group", async () => {
    const body = await requestFor(61);
    expect(body).not.toContain("synthetic.op_0");
    expect(body).not.toContain("synthetic.op_60");
    expect(body).toContain("tools.search");
    expect(body).toMatch(/61 more operation|more operation\(s\) exist/);
  });

  it("60 operations: the request still lists every operation (full disclosure)", async () => {
    const body = await requestFor(60);
    expect(body).toContain("synthetic.op_0");
    expect(body).toContain("synthetic.op_59");
  });

  it("300 operations: the request stays a fraction of the full listing", async () => {
    const reduced = await requestFor(300);
    const full = await requestFor(60);
    expect(reduced).not.toContain("synthetic.op_299");
    expect(reduced.length).toBeLessThan(full.length);
  });
});
