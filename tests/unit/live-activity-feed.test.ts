import { describe, it, expect, afterEach } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { writeAgentConfig } from "../../workers/agents/src/script-engine/agent-config.js";
import { createDOSqlStorage } from "./helpers/sqlite-do-shim.js";
import { DEFAULT_WORKING_MODEL, platformModelPricing } from "@naelao/billing-core";
import { platformCandidateForModel } from "../../workers/agents/src/shared/openrouter-model-catalog.js";

const platformEvidence = platformCandidateForModel(DEFAULT_WORKING_MODEL, "enterprise", {
  ...platformModelPricing(DEFAULT_WORKING_MODEL)!, label: "GLM 5.3 Flash",
});

// §A1 Harness Excellence (chat UI parity): a script-native run writes NO `agent_runs` row (that
// table is legacy-ReAct-only), so GET /runs/:runId always 404'd for the run every real chat message
// actually uses — a client polling mid-run learned nothing beyond "the id doesn't exist yet". This
// proves the fix: while a run is still executing, the SAME route synthesizes a "running" response
// from NaelaoAgentDO's in-memory live-progress map (fed by loop.ts's onProgress checkpoints); once
// the run resolves, the map entry is cleared and the route goes back to its prior 404 behavior
// (there is still no `agent_runs` row — that's the durable TaskDO/run_traces record's job, not
// this ephemeral map's).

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

const ORIGINAL_FETCH = globalThis.fetch;
let pendingRun: Promise<Response> | null = null;
let releasePendingGateway: (() => void) | null = null;

describe("NaelaoAgentDO — live activity feed", () => {
  afterEach(async () => {
    releasePendingGateway?.();
    releasePendingGateway = null;
    await pendingRun?.catch(() => undefined);
    pendingRun = null;
    globalThis.fetch = ORIGINAL_FETCH;
  });

  it("GET /runs/:runId reports live_steps while the run is mid-flight, then retains the completed receipt", async () => {
    const r2 = makeR2();
    const storageValues = new Map<string, unknown>();
    const ctx = { storage: {
      sql: createDOSqlStorage(),
      async get<T>(key: string) { return storageValues.get(key) as T | undefined; },
      async put(key: string, value: unknown) { storageValues.set(key, structuredClone(value)); },
      async delete(key: string) { return storageValues.delete(key); },
      async list<T>(opts?: { prefix?: string }) {
        return new Map([...storageValues.entries()].filter(([key]) => key.startsWith(opts?.prefix ?? "")) as Array<[string, T]>);
      },
      async setAlarm() {},
      async deleteAlarm() {},
    }, waitUntil(promise: Promise<unknown>) { void promise; } };

    // Gate the reasoner's ONE outbound AI Gateway call so the test controls exactly when the run
    // is allowed to finish — giving a real window to observe live progress mid-run rather than
    // racing against however fast the loop happens to execute.
    let releaseGateway: (() => void) | null = null;
    const gatewayGate = new Promise<void>((resolve) => { releaseGateway = resolve; });
    releasePendingGateway = releaseGateway;
    let signalGatewayStarted: (() => void) | null = null;
    const gatewayStarted = new Promise<void>((resolve) => { signalGatewayStarted = resolve; });
    globalThis.fetch = (async () => { throw new Error("unexpected unmocked network fetch in live activity fixture"); }) as typeof fetch;

    const env = {
      ENVIRONMENT: "test",
      PLATFORM_SECRET: "test",
      NAELAO_AIG_TOKEN: "tok",
      OPENROUTER_API_KEY: "synthetic-openrouter-key",
      SCRIPTS_R2: r2,
      MODEL_GATEWAY: { fetch: async () => {
        signalGatewayStarted?.();
        await gatewayGate;
        return Response.json({ choices: [{ message: { content: null,
          tool_calls: [{ function: { name: "answer", arguments: '{"text":"done"}' } }] } }] });
      } },
      BILLING_WORKER: { fetch: async (input: RequestInfo) => {
        const path = new URL((input as Request).url).pathname;
        if (path.endsWith("/usage/llm-tokens/check")) return Response.json({ plan_tier: "enterprise" });
        return Response.json({ ok: true, max_charge_micros: 0 });
      } } as unknown as Fetcher,
      SPACES_WORKER: { fetch: async (input: RequestInfo) => {
        const url = new URL((input as Request).url);
        if (url.pathname === "/spaces/space1/space-bot") {
          return Response.json({ id: "space-bot-project", role: "space", default_agent_id: "naelao-agent" });
        }
        if (url.pathname.endsWith("/group-workspace-authority")) return Response.json({ data: { is_group: false } });
        if (url.pathname.endsWith("/model-policy")) return Response.json({ policy: null });
        if (/\/sessions\/[^/]+\/messages$/.test(url.pathname) && (input as Request).method === "POST") return Response.json({ id: "synthetic-message" }, { status: 201 });
        if (url.pathname.endsWith("/projects/space-bot-project/spend")) {
          const body = await (input as Request).json<{ action?: string; credits?: number }>();
          if (!body.action && body.credits === 0) return Response.json({ capped: false, spent_today: 0 });
          if (body.action === "reserve" && (body.credits ?? 0) <= 1_000_000) return Response.json({ ok: true, reservation_id: "synthetic-hold" });
          if (body.action === "release_reservation" || body.action === "settle_reservation" || body.action === "release_run") return Response.json({ ok: true });
          return Response.json({ error_code: "synthetic_cap_exceeded" }, { status: 402 });
        }
        if (url.pathname.endsWith("/projects/space-bot-project")) return Response.json({ role: "space", default_agent_id: "naelao-agent", execution_ceiling: 6, daily_spend_cap_credits: 1_000_000 });
        return Response.json({ error_code: "fixture_route_not_found" }, { status: 404 });
      } } as unknown as Fetcher,
    };
    const spaceDO = new NaelaoAgentDO(ctx as never, env as never);
    await writeAgentConfig(r2, "space1", "naelao-agent", {
      agentsMd: "# Agent",
      systemPrompt: "You are a helpful assistant.",
      scripts: { prebuilt: [], agent_scripts: "auto", startup_observe: "observe_filesystem" },
      skills: { skills: [] },
    });

    const runId = "run-live-1";
    const runPromise = spaceDO.fetch(new Request("http://agent-do/script/run", {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant1" },
      body: JSON.stringify({ goal: "hi", spaceId: "space1", agentId: "naelao-agent", apiKey: "", runId,
        model: DEFAULT_WORKING_MODEL, openRouterCapabilityEvidence: platformEvidence }),
    }));
    pendingRun = runPromise;

    // Observe only after the synthetic model transport is reached; no timing-based sleep can
    // accidentally inspect before the active Space Bot / policy prerequisites resolve.
    const entryBoundary = await Promise.race([
      gatewayStarted.then(() => "gateway_started" as const),
      runPromise.then(async (response) => `run_finished_${response.status}_${await response.clone().text()}`),
    ]);
    expect(entryBoundary).toBe("gateway_started");

    const midRunResp = await spaceDO.fetch(new Request(`http://agent-do/runs/${runId}`));
    expect(midRunResp.status).toBe(200);
    const midRunBody = await midRunResp.json<{ status: string; live_steps?: Array<{ phase: string; detail?: string }> }>();
    expect(midRunBody.status).toBe("running");
    expect(midRunBody.live_steps?.length).toBeGreaterThan(0);
    expect(midRunBody.live_steps?.some((s) => s.phase === "observe")).toBe(true);
    expect(midRunBody.live_steps?.some((s) => s.phase === "reason")).toBe(true);

    releaseGateway!();
    const finalResp = await runPromise;
    pendingRun = null;
    expect(finalResp.status).toBe(200);

    // The run has resolved — and it must STILL be answerable. This used to assert 404, pinning
    // the behaviour a user reported as "API error 404 when I click continue": a script-native run
    // has no `agent_runs` row, and one dispatched straight into this DO has no TaskDO task, so
    // dropping the entry the moment it finished meant the run existed nowhere and the client's
    // very next poll was told it did not exist — on a run that had actually succeeded.
    const afterResp = await spaceDO.fetch(new Request(`http://agent-do/runs/${runId}`));
    expect(afterResp.status).toBe(200);
    const afterBody = await afterResp.json<{ status: string; final_answer?: string }>();
    expect(afterBody.status, JSON.stringify(afterBody)).toBe("completed");
    expect(afterBody.final_answer).toBe("done");
  }, 15_000);
});
