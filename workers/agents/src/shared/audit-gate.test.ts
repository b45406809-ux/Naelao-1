import { describe, expect, it, vi } from "vitest";
import { SystemOneDecisionClient } from "@naelao/agent-sdk";
import { AuditBudgetDO } from "../do/AuditBudgetDO.js";
import { GatewayReasoner } from "../script-engine/reasoner.js";
import { transcribeDictation } from "../voice/dictation-stt.js";
import { DEFAULT_STT_MODEL, STT_FALLBACK_MODEL } from "@naelao/billing-core";
import { auditGateFor, auditPayloadHash, withAuditGate, type AuditGateEnv } from "./audit-gate.js";

const CONFIG = (microUsd = 100_000, requests = 20, extra: Record<string, unknown> = {}) => JSON.stringify({
  run: { maxMicroUsd: microUsd, maxRequests: requests }, day: { maxMicroUsd: 1_000_000, maxRequests: 200 },
  campaign: { maxMicroUsd: 5_000_000, maxRequests: 1_000 }, maxConcurrent: 2,
  priceBounds: { inputUsdPerMTok: 1, outputUsdPerMTok: 1, sttUsdPerSecond: 0.0001 },
  allowedModels: [DEFAULT_STT_MODEL, STT_FALLBACK_MODEL], ...extra,
});

/** Fake DO storage with real transaction rollback semantics, backing a real AuditBudgetDO behind a fake namespace. */
function budget(config: string | undefined, flag: string | undefined = "true") {
  const data = new Map<string, unknown>();
  const storage = { transaction: async (fn: (t: unknown) => Promise<unknown>) => {
    const copy = new Map(data);
    const txn = { get: async (k: string) => structuredClone(copy.get(k)), put: async (k: string, v: unknown) => { copy.set(k, structuredClone(v)); } };
    const out = await fn(txn);
    data.clear(); for (const [k, v] of copy) data.set(k, v);
    return out;
  } };
  const doEnv = { ...(config ? { AUDIT_SPEND_CONFIG: config } : {}) };
  const instance = new AuditBudgetDO({ storage } as never, doEnv as never);
  const get = vi.fn(() => ({ fetch: (r: Request) => instance.fetch(r) }));
  const AUDIT_BUDGET = { idFromName: (n: string) => n, get } as unknown as DurableObjectNamespace;
  const env: AuditGateEnv = { ...(flag ? { AUDIT_SPEND_ENABLED: flag } : {}), ...(config ? { AUDIT_SPEND_CONFIG: config } : {}), AUDIT_BUDGET };
  const state = () => data.get("audit-spend-state") as { reservations: Record<string, { status: string; settledMicroUsd?: number; payloadHash: string }>; outcomes?: Record<string, unknown> } | undefined;
  return { env, get, state };
}
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const CHAT_BODY = JSON.stringify({ model: "z-ai/glm-5.3-flash", messages: [{ role: "user", content: "hi" }] });
const req = (over = {}) => ({ runId: "r1", kind: "t", body: CHAT_BODY, maxOutputTokens: 1_000, payloadHash: "h", ...over });

describe("withAuditGate", () => {
  it("flag off: passthrough, zero gate calls", async () => {
    const b = budget(CONFIG(), "");
    const dispatch = vi.fn(async () => json({ ok: 1 }));
    expect((await withAuditGate(b.env, req(), dispatch)).status).toBe(200);
    expect(dispatch).toHaveBeenCalledTimes(1); expect(b.get).not.toHaveBeenCalled();
    expect(auditGateFor({ ...b.env, AUDIT_SPEND_ENABLED: "false" })).toBeUndefined();
  });
  it("flag on + missing or invalid config: zero dispatch", async () => {
    for (const config of [undefined, "{not json", JSON.stringify({ run: { maxMicroUsd: 0, maxRequests: 0 } })]) {
      const b = budget(config);
      const dispatch = vi.fn(async () => json({}));
      const res = await withAuditGate({ ...b.env, ...(config ? { AUDIT_SPEND_CONFIG: config } : {}) }, req(), dispatch);
      expect(res.status).toBe(402); expect(dispatch).not.toHaveBeenCalled();
    }
  });
  it("flag on + no binding: zero dispatch", async () => {
    const dispatch = vi.fn(async () => json({}));
    expect((await withAuditGate({ AUDIT_SPEND_ENABLED: "true", AUDIT_SPEND_CONFIG: CONFIG() }, req(), dispatch)).status).toBe(402);
    expect(dispatch).not.toHaveBeenCalled();
  });
  it("settles from usage.cost, then denies when the run cap is exhausted", async () => {
    const b = budget(CONFIG(100_000, 2));
    const dispatch = vi.fn(async () => json({ usage: { cost: 0.0000021 } }));
    expect((await withAuditGate(b.env, req(), dispatch)).status).toBe(200);
    expect(Object.values(b.state()!.reservations)[0]).toMatchObject({ status: "settled", settledMicroUsd: 3 });
    expect((await withAuditGate(b.env, req(), dispatch)).status).toBe(200);
    expect((await withAuditGate(b.env, req(), dispatch)).status).toBe(402);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });
  it("hashes the locked dispatch body and replays a redelivered attempt without another dispatch", async () => {
    const b = budget(CONFIG());
    const request = req({ payloadHash: await auditPayloadHash(CHAT_BODY), idempotency: { stepId: "reasoner_decision#0", attempt: 1 } });
    let dispatchedBody = "";
    const dispatch = vi.fn(async (lockedBody?: string) => {
      dispatchedBody = lockedBody ?? "";
      return json({ choices: [{ message: { content: "done" } }], usage: { cost: 0.000002 } });
    });

    const first = await withAuditGate(b.env, request, dispatch);
    const lockedHash = await auditPayloadHash(dispatchedBody);
    const reservation = Object.values(b.state()!.reservations)[0]!;
    expect(first.status).toBe(200);
    expect(reservation.payloadHash).toBe(lockedHash);
    expect(dispatchedBody).not.toBe(CHAT_BODY);

    const replay = await withAuditGate(b.env, request, dispatch);
    expect(replay.status).toBe(200);
    expect(replay.headers.get("x-audit-gate")).toBe("replay");
    expect(await replay.text()).toBe(await first.clone().text());
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(Object.keys(b.state()!.reservations)).toHaveLength(1);
  });
  it("exhausted budget: zero dispatch; unknown holds stay reserved; 4xx releases", async () => {
    const b = budget(CONFIG(1_500));
    const none = vi.fn(async () => json({ no: "usage" }));
    expect((await withAuditGate(b.env, req(), none)).status).toBe(200); // unknown (no usage.cost), 1000 stays held
    const next = vi.fn(async () => json({}));
    expect((await withAuditGate(b.env, req(), next)).status).toBe(402);
    expect(next).not.toHaveBeenCalled();
    const b2 = budget(CONFIG(1_500));
    await withAuditGate(b2.env, req(), async () => new Response("bad", { status: 400 }));
    expect(Object.values(b2.state()!.reservations)[0]!.status).toBe("released");
    await expect(withAuditGate(b2.env, req(), async () => { throw new Error("net"); })).rejects.toThrow("net");
    expect(Object.values(b2.state()!.reservations)[1]!.status).toBe("unknown");
  });
});

describe("wired paths deny with zero dispatch when the budget is exhausted", () => {
  const exhausted = () => { const b = budget(CONFIG(1, 1)); return b; }; // 1 micro-USD run cap: nothing fits

  it("reasoner main path and external answer", async () => {
    const b = exhausted();
    const fetcher = vi.fn(async () => json({ choices: [{ message: { content: "x" }, finish_reason: "stop" }] }));
    const model = "openrouter/vendor/model";
    const evidence = { id: "vendor/model", model, name: "M", contextLength: 262_144, promptPriceUsdPerToken: 1e-6, completionPriceUsdPerToken: 2e-6,
      inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"], catalogObservedAt: new Date().toISOString() };
    const reasoner = new GatewayReasoner({ apiKey: "", gateway: { accountId: "a", gatewayId: "g", openRouterApiKey: "k" }, ctx: { spaceId: "s", agentId: "a", model }, model,
      openRouterCapabilityEvidence: evidence as never, fetcher: fetcher as never, auditGate: auditGateFor(b.env)!, auditRunId: "run-x" });
    const decision = await reasoner.decide({ goal: "hi", level: "L2", snapshot: {}, candidates: [], availableOperations: [], priorSteps: [] } as never);
    expect(fetcher).not.toHaveBeenCalled();
    expect(decision.action).toBe("give_up");
    await expect(reasoner.answerExternal({ question: "hi?", sources: [{ title: "t", content: "c" }] })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reasoner without a gate dispatches exactly as before", async () => {
    const fetcher = vi.fn(async () => json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }));
    const model = "openrouter/vendor/model";
    const reasoner = new GatewayReasoner({ apiKey: "", gateway: { accountId: "a", gatewayId: "g", openRouterApiKey: "k" }, ctx: { spaceId: "s", agentId: "a", model }, model,
      openRouterCapabilityEvidence: { id: "vendor/model", model, name: "M", contextLength: 262_144, promptPriceUsdPerToken: 1e-6, completionPriceUsdPerToken: 2e-6,
        inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"], catalogObservedAt: new Date().toISOString() } as never, fetcher: fetcher as never });
    await reasoner.answerExternal({ question: "hi?", sources: [{ title: "t", content: "c" }] });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("dictation STT including the Whisper to Qwen retry", async () => {
    const audio = new Uint8Array(12_000).fill(7);
    const run = async (b: ReturnType<typeof budget>, fetchImpl: typeof fetch) => transcribeDictation(
      { ...b.env, PLATFORM_SECRET: "s", OPENROUTER_API_KEY: "k", BILLING_WORKER: { fetch: async () => Response.json({ ok: true }) } as unknown as Fetcher },
      { tenantId: "t", spaceId: "sp", plan: "free", configJson: "{}", bytes: audio, contentType: "audio/webm", loadByokKey: async () => null, fetchImpl, runId: "stt:1" });
    const blocked = vi.fn(async () => json({ text: "x" }));
    const denied = await run(exhausted(), blocked as never);
    expect(blocked).not.toHaveBeenCalled(); expect(denied.ok).toBe(false);
    // Budget fits exactly one attempt: primary 503 -> retry must be admitted separately and denied (concurrency/cost), so one dispatch.
    const b = budget(CONFIG(10_000_000, 1));
    const fail = vi.fn(async () => new Response("down", { status: 503 }));
    const result = await run(b, fail as never);
    expect(fail).toHaveBeenCalledTimes(1); expect(result.ok).toBe(false);
    // With room for two attempts both are admitted and counted.
    const b2 = budget(CONFIG(10_000_000, 2));
    const fail2 = vi.fn(async () => new Response("down", { status: 503 }));
    await run(b2, fail2 as never);
    expect(fail2).toHaveBeenCalledTimes(2); expect(Object.keys(b2.state()!.reservations)).toHaveLength(2);
    // Success settles from usage.cost.
    const b3 = budget(CONFIG());
    const ok = await run(b3, (async () => json({ text: "hi", usage: { seconds: 1, cost: 0.00001 } })) as never);
    expect(ok.ok).toBe(true);
    expect(Object.values(b3.state()!.reservations)[0]).toMatchObject({ status: "settled", settledMicroUsd: 10 });
  });

  it("decisions client (fast-decision) and flag-off passthrough", async () => {
    const fetchSpy = vi.fn(async () => json({ answers: {}, model: "m", usage: { input_tokens: 1, output_tokens: 1, cost: 0.000001 } }));
    const gated = new SystemOneDecisionClient({ apiKey: "k", fetch: fetchSpy as never, auditGate: auditGateFor(exhausted().env)!, maxRetries: 0 });
    await gated.decide?.({} as never, { q: { type: "choice", prompt: "p", choices: ["a"] } } as never).catch(() => undefined);
    await (gated as unknown as { post(m: string, s: unknown, q: unknown): Promise<unknown> }).post("m", {}, {});
    expect(fetchSpy).not.toHaveBeenCalled();
    const open = new SystemOneDecisionClient({ apiKey: "k", fetch: fetchSpy as never, maxRetries: 0 });
    await (open as unknown as { post(m: string, s: unknown, q: unknown): Promise<unknown> }).post("m", {}, {});
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
