import { describe, it, expect, vi } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { writeAgentConfig } from "../../workers/agents/src/script-engine/agent-config.js";
import { createDOSqlStorage } from "./helpers/sqlite-do-shim.js";

// Security audit follow-up (observability gap): NaelaoAgentDO now posts one row to SpaceDO's new
// agent_activity_log per run completion/failure (handleScriptRun) and per approval request
// (notifyApprovalRequested) — the builder-facing "what has my agent been doing" surface. This
// exercises that the calls actually fire with the right shape. Its run case supplies synthetic
// current capability/price evidence, then has the existing zero-credit project cap refuse the
// reservation before inference; a global fetch trap proves the fixture cannot reach a provider.

function makeR2(): R2Bucket {
  const store = new Map<string, string>();
  const bucket = {
    async put(key: string, value: unknown) {
      const text = typeof value === "string" ? value
        : value instanceof ArrayBuffer ? new TextDecoder().decode(value)
        : ArrayBuffer.isView(value) ? new TextDecoder().decode(value as Uint8Array)
        : String(value);
      store.set(key, text);
      return {} as R2Object;
    },
    async get(key: string) {
      if (!store.has(key)) return null;
      const text = store.get(key)!;
      const bytes = new TextEncoder().encode(text);
      return { size: bytes.byteLength, uploaded: new Date(), async text() { return text; }, async arrayBuffer() { return bytes.slice().buffer; }, get body() { return text; } } as unknown as R2ObjectBody;
    },
    async head(key: string) {
      return store.has(key) ? ({} as R2Object) : null;
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
    async list(opts?: { prefix?: string }) {
      const prefix = opts?.prefix ?? "";
      const objects = [...store.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ key: k, size: store.get(k)!.length, uploaded: new Date(), etag: "x" }));
      return { objects, truncated: false, cursor: undefined } as unknown as R2Objects;
    },
  };
  return bucket as unknown as R2Bucket;
}

function makeSpacesWorker() {
  const activityCalls: Array<Record<string, unknown>> = [];
  const spaceWorkerCalls: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
  const fetcher = {
    async fetch(input: RequestInfo) {
      const req = input as Request;
      const url = new URL(typeof input === "string" ? input : req.url);
      let body: Record<string, unknown> | undefined;
      if (req.method !== "GET" && req.headers.get("content-type")?.includes("application/json")) {
        body = await req.clone().json<Record<string, unknown>>().catch(() => undefined);
      }
      spaceWorkerCalls.push({ path: url.pathname, method: req.method, ...(body ? { body } : {}) });
      if (/\/internal\/spaces\/[^/]+\/agent-activity$/.test(url.pathname) && req.method === "POST") {
        activityCalls.push(body ?? {});
        return Response.json({ ok: true }, { status: 201 });
      }
      if (/\/spaces\/[^/]+\/space-bot$/.test(url.pathname) && req.method === "POST") {
        return Response.json({ id: "bot1", role: "space", default_agent_id: "naelao-agent" });
      }
      if (/\/internal\/spaces\/[^/]+\/sessions\/[^/]+\/group-workspace-authority$/.test(url.pathname) && req.method === "POST") {
        return Response.json({ data: { is_group: false } });
      }
      if (/\/spaces\/[^/]+\/projects\/[^/]+\/spend$/.test(url.pathname) && req.method === "POST") {
        return Response.json({ error_code: "project_spend_cap_reached" }, { status: 402 });
      }
      if (/\/spaces\/[^/]+\/projects\/[^/]+\/assistant-access$/.test(url.pathname)) {
        return Response.json({ effective_role: "owner", authorization_revision: 1 });
      }
      if (/\/spaces\/[^/]+\/sessions\/[^/]+\/messages$/.test(url.pathname) && req.method === "POST") {
        return Response.json({ ok: true }, { status: 201 });
      }
      if (/^\/spaces\/[^/]+\/projects\/[^/]+$/.test(url.pathname)) {
        return Response.json({ id: "bot1", role: "space", execution_ceiling: 2, daily_spend_cap_credits: 0 });
      }
      if (/^\/internal\/spaces\/[^/]+\/model-policy$/.test(url.pathname)) return Response.json({ policy: null });
      if (url.pathname === "/internal/pricing-catalog") return Response.json({ external_revenue_cut: { enabled: false } });
      if (url.pathname === "/internal/business-subscription-status") return Response.json({ gated: false, active: true, reason: "" });
      return new Response("not found", { status: 404 });
    },
  } as unknown as Fetcher;
  return { fetcher, activityCalls, spaceWorkerCalls };
}

// logAgentActivity (and its caller, notifyApprovalRequested for the approval path) are fired via
// `void`, not awaited by the response — a fixed-delay flush is flaky since the number of
// microtask hops before the fetch actually resolves isn't fixed. Poll instead.
async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function makeHitlApprovalDoNamespace(): DurableObjectNamespace {
  const stub = {
    async fetch() {
      return Response.json({ approval_id: "appr-1" }, { status: 201 });
    },
  };
  return {
    idFromName: (name: string) => ({ toString: () => name }) as unknown as DurableObjectId,
    get: () => stub as unknown as DurableObjectStub,
  } as unknown as DurableObjectNamespace;
}

async function makeDO() {
  const r2 = makeR2();
  const ctx = { storage: { sql: createDOSqlStorage(), async get() { return undefined; }, async put() {}, async delete() { return true; }, async setAlarm() {}, async deleteAlarm() {} }, waitUntil(promise: Promise<unknown>) { void promise; } };
  const { fetcher: spacesWorker, activityCalls, spaceWorkerCalls } = makeSpacesWorker();
  const billingCalls: string[] = [];
  const billingWorker = {
    async fetch(input: RequestInfo) {
      const req = input as Request;
      const url = new URL(typeof input === "string" ? input : req.url);
      billingCalls.push(`${req.method} ${url.pathname}`);
      if (url.pathname === "/internal/usage/llm-tokens/check") return Response.json({ plan_tier: "free" });
      throw new Error(`Unexpected billing fixture request: ${req.method} ${url.pathname}`);
    },
  } as unknown as Fetcher;
  const env = {
    PLATFORM_SECRET: "test",
    // Synthetic sentinel only. The supported plan model uses the local pinned rate card, while
    // the project's zero-credit cap refuses reservation before any model dispatch.
    OPENROUTER_API_KEY: "synthetic-no-dispatch",
    BILLING_WORKER: billingWorker,
    KNOWLEDGE_WORKER: { fetch: async () => new Response("{}") } as unknown as Fetcher,
    SPACES_WORKER: spacesWorker,
    SCRIPTS_R2: r2,
    HITL_APPROVAL_DO: makeHitlApprovalDoNamespace(),
  };
  const spaceDO = new NaelaoAgentDO(ctx as never, env as never);
  await writeAgentConfig(r2, "space1", "naelao-agent", {
    agentsMd: "# Agent",
    systemPrompt: "You are a support bot.",
    scripts: { prebuilt: ["notifications"], agent_scripts: "auto", startup_observe: "observe_filesystem" },
    skills: { skills: [] },
  });
  return { spaceDO, activityCalls, spaceWorkerCalls, billingCalls };
}

describe("NaelaoAgentDO — agent_activity_log posting", () => {
  it("posts a completion activity row after a synthetic priced private session is denied by its project cap, without provider dispatch", async () => {
    const { spaceDO, activityCalls, spaceWorkerCalls, billingCalls } = await makeDO();
    const providerFetch = vi.fn(async (input: RequestInfo | URL) => {
      throw new Error(`External fetch is forbidden in this fixture: ${String(input)}`);
    });
    vi.stubGlobal("fetch", providerFetch);
    try {
      const model = "openrouter/z-ai/glm-5.3-flash";
      const res = await spaceDO.fetch(new Request("http://agent-do/script/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          goal: "help the customer", spaceId: "space1", agentId: "naelao-agent", tenantId: "tenant1",
          model, sessionId: "owner-private-session", userId: "owner1",
          openRouterCapabilityEvidence: {
            id: "z-ai/glm-5.3-flash", model, name: "Synthetic pinned-plan fixture", contextLength: 200_000,
            promptPriceUsdPerToken: 0, completionPriceUsdPerToken: 0,
            inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
            catalogObservedAt: new Date().toISOString(), payer: "platform", payerPlan: "free",
          },
        }),
      }));
      expect(res.status).toBeLessThan(500);
      try {
        await waitFor(() => activityCalls.some((c) => c["event_type"] === "run_completed"));
      } catch {
        throw new Error(JSON.stringify({ status: res.status, response: await res.clone().text(), activityCalls, spaceWorkerCalls, billingCalls }));
      }
      expect(activityCalls).toContainEqual(expect.objectContaining({
        space_id: "space1", agent_id: "naelao-agent", event_type: "run_completed",
        summary: expect.stringContaining("project spend cap"),
      }));
      expect(spaceWorkerCalls).toContainEqual(expect.objectContaining({
        path: "/internal/spaces/space1/sessions/owner-private-session/group-workspace-authority", method: "POST",
        body: { actor_user_id: "owner1", bot_id: "bot1" },
      }));
      expect(billingCalls).toContain("GET /internal/usage/llm-tokens/check");
      expect(spaceWorkerCalls.some((call) => call.path === "/spaces/space1/projects/bot1/spend"
        && call.body?.["action"] === "reserve")).toBe(true);
      expect(providerFetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("posts an approval_requested row when an approval opens", async () => {
    const { spaceDO, activityCalls } = await makeDO();
    // Directly exercise the approvals/create-external path, which calls notifyApprovalRequested.
    const res = await spaceDO.fetch(new Request("http://agent-do/approvals/create-external", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: "space1", tenantId: "tenant1", agentId: "naelao-agent",
        actionKey: "send_email", description: "wants to email a customer",
      }),
    }));
    expect(res.status).toBeLessThan(500);
    await waitFor(() => activityCalls.some((c) => c["event_type"] === "approval_requested"));
    const approvalEvents = activityCalls.filter((c) => c["event_type"] === "approval_requested");
    expect(approvalEvents).toHaveLength(1);
    expect(approvalEvents[0]).toMatchObject({ space_id: "space1", agent_id: "naelao-agent" });
  });
});
