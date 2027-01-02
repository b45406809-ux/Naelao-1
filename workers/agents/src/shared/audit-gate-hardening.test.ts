import { describe, expect, it, vi } from "vitest";
import { DEFAULT_STT_MODEL, OPENROUTER_CHEAPEST_PROVIDER_ROUTING } from "@naelao/billing-core";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { AuditBudgetDO } from "../do/AuditBudgetDO.js";
import { NaelaoAgentDO } from "../do/NaelaoAgentDO.js";
import { auditBudgetCheck, auditHeadroom, observeUsageStream, withAuditGate, type AuditGateEnv, type AuditGateRequest } from "./audit-gate.js";

const MODEL = "z-ai/glm-5.3-flash";
const CONFIG = (over: Record<string, unknown> = {}, runMicro = 100_000) => JSON.stringify({
  run: { maxMicroUsd: runMicro, maxRequests: 20 }, day: { maxMicroUsd: 1_000_000, maxRequests: 200 },
  campaign: { maxMicroUsd: 5_000_000, maxRequests: 1_000 }, maxConcurrent: 2,
  priceBounds: { inputUsdPerMTok: 2, outputUsdPerMTok: 3, sttUsdPerSecond: 0.0001 }, allowedModels: [DEFAULT_STT_MODEL], ...over,
});
function budget(config: string | undefined, flag: string | undefined = "true") {
  const data = new Map<string, unknown>();
  const storage = { transaction: async (fn: (t: unknown) => Promise<unknown>) => {
    const copy = new Map(data);
    const txn = { get: async (k: string) => structuredClone(copy.get(k)), put: async (k: string, v: unknown) => { copy.set(k, structuredClone(v)); } };
    const out = await fn(txn);
    data.clear(); for (const [k, v] of copy) data.set(k, v);
    return out;
  } };
  const instance = new AuditBudgetDO({ storage } as never, { ...(config ? { AUDIT_SPEND_CONFIG: config } : {}) } as never);
  const get = vi.fn(() => ({ fetch: (r: Request) => instance.fetch(r) }));
  const AUDIT_BUDGET = { idFromName: (n: string) => n, get } as unknown as DurableObjectNamespace;
  const env: AuditGateEnv = { ...(flag ? { AUDIT_SPEND_ENABLED: flag } : {}), ...(config ? { AUDIT_SPEND_CONFIG: config } : {}), AUDIT_BUDGET };
  const state = () => data.get("audit-spend-state") as { reservations: Record<string, { status: string; reservedMicroUsd: number; settledMicroUsd?: number }> } | undefined;
  const stop = () => instance.fetch(new Request("http://audit-budget/stop", { method: "POST", body: JSON.stringify({ reason: "operator" }) }));
  return { env, get, state, stop };
}
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const body = (over: Record<string, unknown> = {}) => JSON.stringify({ model: MODEL, messages: [{ role: "user", content: "hi" }], ...over });
const req = (over: Partial<AuditGateRequest> = {}): AuditGateRequest => ({ runId: "r1", kind: "t", body: body(), maxOutputTokens: 100, payloadHash: "h", ...over });

describe("routing lock and price bounds", () => {
  it("forces the cheapest no-fallback routing with max_price from the config and sizes the reserve from bounds", async () => {
    const b = budget(CONFIG());
    let sent = "";
    const dispatch = vi.fn(async (locked?: string) => { sent = locked ?? ""; return json({ usage: { cost: 0.000001 } }); });
    const original = body({ provider: { order: ["premium"], allow_fallbacks: true, sort: "latency" } });
    expect((await withAuditGate(b.env, req({ body: original }), dispatch)).status).toBe(200);
    const parsed = JSON.parse(sent);
    expect(parsed.provider).toEqual({ ...OPENROUTER_CHEAPEST_PROVIDER_ROUTING.provider, allow_fallbacks: false, max_price: { prompt: 2, completion: 3 }, data_collection: "deny", zdr: true });
    expect(parsed.model).toBe(MODEL);
    const expected = Math.ceil(new TextEncoder().encode(sent).byteLength * 2 + 100 * 3);
    expect(Object.values(b.state()!.reservations)[0]!.reservedMicroUsd).toBe(expected);
  });
  it("denies caller model overrides, fallback model lists and unsupported charge types with zero dispatch", async () => {
    const dispatch = vi.fn(async () => json({}));
    const cases: Array<Partial<AuditGateRequest>> = [
      { body: body({ model: "anthropic/claude-opus" }) },
      { body: body({ model: "openrouter/anthropic/claude-opus" }) },
      { model: "openai/gpt-5" },
      { body: body({ models: [MODEL, "openai/gpt-5"] }) },
      { kind: "tts:some-voice" },
      { kind: `stt:other/whisper`, sttSeconds: 3, body: undefined },
    ];
    for (const c of cases) {
      const b = budget(CONFIG());
      const res = await withAuditGate(b.env, req(c), dispatch);
      expect(res.status).toBe(402);
      expect(["model_override_denied", "fallback_models_denied", "unsupported_charge_type"]).toContain((await res.json() as { error: { reason: string } }).error.reason);
      expect(b.state()).toBeUndefined();
    }
    expect(dispatch).not.toHaveBeenCalled();
  });
  it("accepts the openrouter/ prefixed default and an explicitly whitelisted model", async () => {
    const dispatch = vi.fn(async () => json({ usage: { cost: 0 } }));
    const b = budget(CONFIG({ allowedModels: ["vendor/other"] }));
    expect((await withAuditGate(b.env, req({ body: body({ model: `openrouter/${MODEL}` }) }), dispatch)).status).toBe(200);
    expect((await withAuditGate(b.env, req({ body: body({ model: "vendor/other" }) }), dispatch)).status).toBe(200);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });
  it("denies when price bounds are missing or invalid, and sizes STT from the per-second bound", async () => {
    const dispatch = vi.fn(async () => json({}));
    for (const priceBounds of [undefined, { inputUsdPerMTok: 1 }, { inputUsdPerMTok: -1, outputUsdPerMTok: 1 }, { inputUsdPerMTok: "1", outputUsdPerMTok: 1 }]) {
      const b = budget(CONFIG({ priceBounds }));
      const res = await withAuditGate(b.env, req(), dispatch);
      expect(res.status).toBe(402);
      expect((await res.json() as { error: { reason: string } }).error.reason).toBe("price_bounds_missing");
    }
    expect(dispatch).not.toHaveBeenCalled();
    const noStt = budget(CONFIG({ priceBounds: { inputUsdPerMTok: 1, outputUsdPerMTok: 1 } }));
    expect((await withAuditGate(noStt.env, req({ kind: `stt:${DEFAULT_STT_MODEL}`, body: undefined, sttSeconds: 2 }), dispatch)).status).toBe(402);
    const b = budget(CONFIG());
    const ok = vi.fn(async () => json({ usage: { cost: 0.00001 } }));
    expect((await withAuditGate(b.env, req({ kind: `stt:${DEFAULT_STT_MODEL}`, body: undefined, sttSeconds: 2.2 }), ok)).status).toBe(200);
    expect(Object.values(b.state()!.reservations)[0]!.reservedMicroUsd).toBe(300); // ceil(2.2)=3s x $0.0001
  });
});

describe("budget stop before a step (run entry, spawn, redelivery, resume)", () => {
  it("auditBudgetCheck: passthrough when off, stopped scopes when on", async () => {
    const off = budget(CONFIG(), "");
    expect(await auditBudgetCheck(off.env, "run:x")).toEqual({ ok: true });
    expect(off.get).not.toHaveBeenCalled();
    const b = budget(CONFIG({ run: { maxMicroUsd: 100_000, maxRequests: 1 } }));
    expect(await auditBudgetCheck(b.env, "run:x")).toEqual({ ok: true });
    await withAuditGate(b.env, req({ runId: "run:x" }), async () => json({ usage: { cost: 0.000001 } })); // one request used: run request cap reached
    expect(await auditBudgetCheck(b.env, "run:x")).toMatchObject({ ok: false, scope: "run" });
    expect(await auditBudgetCheck(b.env, "run:y")).toEqual({ ok: true });
    await b.stop();
    expect(await auditBudgetCheck(b.env, "run:y")).toMatchObject({ ok: false, reason: "global_stop", scope: "global" });
    expect(await auditBudgetCheck({ AUDIT_SPEND_ENABLED: "true" }, "run:y")).toMatchObject({ ok: false, reason: "budget_unconfigured" });
    expect((await auditHeadroom(b.env, "run:x"))!.run).toMatchObject({ spentMicroUsd: 1, limitMicroUsd: 100_000, requests: 1, maxRequests: 1 });
  });

  function agent(b: ReturnType<typeof budget>) {
    const kv = new Map<string, unknown>();
    const kvApi = { get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => { kv.set(k, v); }, delete: async (k: string) => kv.delete(k),
      list: async () => new Map(), transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(kvApi) };
    const storage = Object.assign(createDOStorage(), kvApi, { getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {} });
    const childFetch = vi.fn(async () => Response.json({}));
    const instance = new NaelaoAgentDO({ storage, id: { toString: () => "do-1" }, waitUntil: () => {} } as never,
      { PLATFORM_SECRET: "s", ...b.env, NAELAO_AGENT_DO: { idFromName: (n: string) => n, get: () => ({ fetch: childFetch }) } } as never);
    (instance as unknown as { ensureInit(): void }).ensureInit();
    return { instance, storage, childFetch };
  }
  const scriptRun = (runId: string) => new Request("http://agent-do/script/run", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ goal: "g", spaceId: "space-a", agentId: "agent", tenantId: "tenant-a", sessionId: "sess", runId, projectId: "project-a" }) });
  const terminal = (storage: { sql: { exec(q: string, ...a: unknown[]): { toArray(): unknown[] } } }, runId: string) =>
    (storage.sql.exec("SELECT terminal_json FROM run_state WHERE run_id=?", runId).toArray() as Array<{ terminal_json: string | null }>)[0]?.terminal_json;

  it("a stopped run does not start: persists a terminal budget_stopped outcome; redelivery and resume replay it", async () => {
    const b = budget(CONFIG()); await b.stop();
    const a = agent(b);
    const handle = (r: Request, c?: unknown) => (a.instance as unknown as { handleScriptRun(r: Request, c?: unknown): Promise<Response> }).handleScriptRun(r, c);
    const first = await handle(scriptRun("run-1"));
    expect(first.status).toBe(402);
    expect(await first.json()).toMatchObject({ error_code: "budget_stopped" });
    expect(JSON.parse(terminal(a.storage as never, "run-1")!)).toMatchObject({ status: "failed", error: "budget_stopped:global_stop", error_code: "budget_stopped" });
    // Queue redelivery of the same run id replays the terminal receipt.
    const again = await handle(scriptRun("run-1"));
    expect(await again.json()).toMatchObject({ status: "failed", error: "budget_stopped:global_stop" });
    // Resume entry (goal budget resume continuation) is stopped before any step.
    const resumed = await handle(scriptRun("run-2"), { goalResume: { parentRunId: "run-1", objective: "g", tasks: [] } });
    expect(resumed.status).toBe(402);
    expect(a.childFetch).not.toHaveBeenCalled();
    expect(Object.keys(b.state()!.reservations)).toHaveLength(0); // the check reserved nothing
  });

  it("worker spawn is a confirmed non-dispatch with a terminal outcome for the parent run", async () => {
    const b = budget(CONFIG()); await b.stop();
    const a = agent(b);
    // The parent run must be open for its terminal outcome to persist.
    (a.instance as unknown as { openDurableRun(r: string, s: string): void }).openDurableRun("run-p", "sess");
    const hooks = (a.instance as unknown as { buildOrchestrationHooks: (...x: unknown[]) => { spawnSubAgent?: (c: unknown) => Promise<any> } })
      .buildOrchestrationHooks("space-a", "agent", "tenant-a", "key", "run-p", undefined, "project-a", undefined, "user-a", undefined, "claude-sonnet-4-6", "low", undefined);
    const receipt = await hooks.spawnSubAgent!({ tasks: [{ sub_agent_id: "w1", goal: "x" }] });
    expect(receipt.results).toEqual([{ id: "w1", ok: false, status: "budget_stopped", error: "budget_stopped:global_stop", failure_confirmed: true }]);
    expect(a.childFetch).not.toHaveBeenCalled();
    expect(JSON.parse(terminal(a.storage as never, "run-p")!)).toMatchObject({ status: "failed", error_code: "budget_stopped" });
    // Resume of an existing worker goes through the same hook.
    const sendHook = hooks as unknown as { sendToSubAgent?: (id: string, t: unknown) => Promise<any> };
    if (sendHook.sendToSubAgent) expect((await sendHook.sendToSubAgent("w1", "continue")).results[0].status).toBe("budget_stopped");
    expect(a.childFetch).not.toHaveBeenCalled();
  });
});

describe("redelivery idempotency", () => {
  it("replays the recorded outcome for the same (run, step, attempt); a deliberate retry gets attempt+1", async () => {
    const b = budget(CONFIG());
    const dispatch = vi.fn(async () => json({ id: "gen-1", usage: { cost: 0.000004 } }));
    const call = (attempt: number, over: Partial<AuditGateRequest> = {}) => withAuditGate(b.env, req({ idempotency: { stepId: "plan#0", attempt }, ...over }), dispatch);
    const first = await call(1);
    const redelivered = await call(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(redelivered.headers.get("x-audit-gate")).toBe("replay");
    expect(await redelivered.json()).toEqual(await first.json());
    expect(Object.keys(b.state()!.reservations)).toHaveLength(1); // no second reservation
    expect((await call(2)).status).toBe(200);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(Object.keys(b.state()!.reservations)).toHaveLength(2);
    // Same key, different payload: conflict, no dispatch.
    const conflict = await call(1, { body: body({ messages: [{ role: "user", content: "different payload" }] }) });
    expect(conflict.status).toBe(402);
    expect((await conflict.json() as { error: { reason: string } }).error.reason).toBe("idempotency_conflict");
    expect(dispatch).toHaveBeenCalledTimes(2);
  });
  it("a redelivery with no recorded outcome (stream, unknown) is denied without dispatch", async () => {
    const b = budget(CONFIG());
    const dispatch = vi.fn(async () => new Response("data: {}\n\n", { headers: { "content-type": "text/event-stream" } }));
    const stream = await withAuditGate(b.env, req({ idempotency: { stepId: "s", attempt: 1 } }), dispatch);
    await stream.text(); // no usage chunk: stays unknown
    const again = await withAuditGate(b.env, req({ idempotency: { stepId: "s", attempt: 1 } }), dispatch);
    expect(again.status).toBe(402);
    expect((await again.json() as { error: { reason: string } }).error.reason).toBe("unknown_dispatch_no_retry");
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});

describe("stream settlement", () => {
  const sse = (chunks: string[]) => new Response(new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); } }),
    { headers: { "content-type": "text/event-stream" } });
  const payload = ['data: {"choices":[{"delta":{"content":"hel"}}]}\n\n', 'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n', 'data: {"usage":{"cost":0.0000'];
  it("settles from the final usage chunk (split across reads) and leaves the bytes untouched", async () => {
    const b = budget(CONFIG());
    const chunks = [...payload, '07}}\n\n', "data: [DONE]\n\n"];
    const res = await withAuditGate(b.env, req(), async () => sse(chunks));
    expect(await res.text()).toBe(chunks.join(""));
    expect(Object.values(b.state()!.reservations)[0]).toMatchObject({ status: "settled", settledMicroUsd: 7 });
  });
  it("no usage chunk: stays unknown (fully reserved); no dispatch retry later", async () => {
    const b = budget(CONFIG());
    const res = await withAuditGate(b.env, req(), async () => sse(payload.slice(0, 2)));
    expect(await res.text()).toBe(payload.slice(0, 2).join(""));
    expect(Object.values(b.state()!.reservations)[0]!.status).toBe("unknown");
  });
  it("a cancelled stream reports unknown, not settled", async () => {
    const finish = vi.fn(async () => undefined);
    const res = observeUsageStream(sse(payload), finish);
    await res.body!.cancel();
    expect(finish).toHaveBeenCalledWith(undefined);
  });
});

describe("headroom log events", () => {
  it("the budget DO logs audit_budget_threshold at 50%, 80% and stop exactly once per scope", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const b = budget(CONFIG({}, 15_000));
      // Reserve is ~6.5k micro each (2000 output tokens); settle just under it.
      const spend = () => withAuditGate(b.env, req({ maxOutputTokens: 2_000 }), async () => json({ usage: { cost: 0.0063 } }));
      expect((await spend()).status).toBe(200);
      expect((await spend()).status).toBe(200);   // 6.3k settled + 6.5k held = ~85%: crosses 50 and 80
      expect((await spend()).status).toBe(402);   // would exceed the cap: denied, no new events
      await b.stop(); await b.stop();
      const events = log.mock.calls.map(c => { try { return JSON.parse(String(c[0])); } catch { return null; } })
        .filter((e): e is { event: string; scope: string; threshold: string; limitMicroUsd: number } => e?.event === "audit_budget_threshold");
      const run = events.filter(e => e.scope === "run:r1");
      expect(run.map(e => e.threshold)).toEqual(["50", "80"]);
      expect(run[0]!.limitMicroUsd).toBe(15_000);
      expect(events.filter(e => e.scope === "global").map(e => e.threshold)).toEqual(["stop"]);
    } finally { log.mockRestore(); }
  });
});
