import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import { DEFAULT_WORKING_MODEL, platformModelPricing } from "@naelao/billing-core";
import { platformCandidateForModel } from "../shared/openrouter-model-catalog.js";
import { writeAgentConfig } from "../script-engine/agent-config.js";
import billing from "../../../billing/src/index.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

const secret = "script-run-usage-test-secret";
const pricing = platformModelPricing(DEFAULT_WORKING_MODEL)!;
const evidence = platformCandidateForModel(DEFAULT_WORKING_MODEL, "free", { ...pricing, label: "Test model" });
const migration = (name: string) => readFileSync(join(__dirname, "../../../../infra/migrations", name), "utf8");
const usageEvents = `CREATE TABLE usage_events(id TEXT PRIMARY KEY,org_id TEXT NOT NULL,space_id TEXT,event_type TEXT NOT NULL,quantity INTEGER NOT NULL DEFAULT 1,recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
  event_hash TEXT UNIQUE,schema_version INTEGER NOT NULL DEFAULT 1,unit TEXT,rate_card_version TEXT,cost_credits INTEGER,project_id TEXT,run_id TEXT,provider TEXT,model_id TEXT,payer_kind TEXT,decision TEXT,metadata_json TEXT,
  service_identity_id TEXT,service_authorization_revision TEXT,installation_id TEXT,connector_provider TEXT,runtime_tier INTEGER,subject_hash TEXT,seed_batch_id TEXT,
  charge_micros INTEGER,provider_cost_micros INTEGER,price_status TEXT)`;

function makeBillingDb() {
  const db = createFakeD1([usageEvents,
    migration("0334_usage_events_quota_window_index.sql"), migration("0335_credit_ledger.sql"), migration("0336_billing_shadow_decisions.sql"),
    migration("0337_credit_ledger_draw_reservations.sql"), migration("0339_openrouter_generation_receipts.sql"), migration("0340_credit_wallet_usage_micros.sql"),
    migration("0098_llm_token_reservations.sql"), migration("0328_llm_token_reservations_max_charge_micros.sql"), migration("0329_llm_token_reservations_project_attribution.sql"),
    migration("0312_usage_events_token_split.sql"), migration("0152_decision_call_reservations.sql"), migration("0345_usage_quota_daily_rollups.sql"),
    "ALTER TABLE llm_token_reservations ADD COLUMN service_identity_id TEXT", "ALTER TABLE llm_token_reservations ADD COLUMN service_authorization_revision TEXT",
    migration("0315_group_llm_billing_attribution.sql"), migration("0330_llm_reservations_payer_attribution.sql"), migration("0343_llm_usage_chain_attribution.sql"),
    "CREATE TABLE subscriptions(org_id TEXT PRIMARY KEY, plan_tier TEXT)", "CREATE TABLE orgs(id TEXT PRIMARY KEY, plan_tier TEXT, allow_quota_overage INTEGER NOT NULL DEFAULT 0)",
  ]);
  db.db.exec("INSERT INTO subscriptions VALUES('org-a','free'); INSERT INTO orgs VALUES('org-a','free',0)");
  return db;
}

function makeR2(): R2Bucket {
  const files = new Map<string, string>();
  return {
    async put(key: string, value: unknown) { files.set(key, typeof value === "string" ? value : new TextDecoder().decode(value as ArrayBuffer)); return {} as R2Object; },
    async get(key: string) {
      const value = files.get(key);
      if (value === undefined) return null;
      const bytes = new TextEncoder().encode(value);
      return { size: bytes.byteLength, uploaded: new Date(), async text() { return value; }, async arrayBuffer() { return bytes.slice().buffer; }, get body() { return value; } } as unknown as R2ObjectBody;
    },
    async head(key: string) { return files.has(key) ? ({} as R2Object) : null; },
    async delete(key: string) { files.delete(key); },
    async list(opts?: { prefix?: string }) { return { objects: [...files.keys()].filter(key => key.startsWith(opts?.prefix ?? "")).map(key => ({ key, size: 1, uploaded: new Date(), etag: "fixture" })), truncated: false } as unknown as R2Objects; },
  } as unknown as R2Bucket;
}

function makeRun(responses: number[]) {
  const storageBase = createDOStorage();
  const kv = new Map<string, unknown>();
  const storage = Object.assign(storageBase, {
    async get(key: string) { return kv.get(key); }, async put(key: string, value: unknown) { kv.set(key, value); },
    async delete(key: string) { return kv.delete(key); },
    async list({ prefix = "", limit = 1000 }: { prefix?: string; limit?: number } = {}) { return new Map([...kv.entries()].filter(([key]) => key.startsWith(prefix)).slice(0, limit)); },
    async getAlarm() { return null; }, async setAlarm() {}, async deleteAlarm() {},
  });
  const bucket = makeR2();
  const billingDb = makeBillingDb();
  const usageRequests: Array<Record<string, unknown>> = [];
  const spaceSpendRequests: Array<Record<string, unknown>> = [];
  let modelCalls = 0;
  const spaces = { async fetch(request: Request) {
    const path = new URL(request.url).pathname;
    let body: Record<string, unknown> = {};
    if (request.method === "POST") { try { body = await request.clone().json() as Record<string, unknown>; } catch { /* empty body */ } }
    if (path.endsWith("/spend")) spaceSpendRequests.push(body);
    if (path.endsWith("/space-bot")) return Response.json({ id: "project-space-bot", role: "space", default_agent_id: "agent-a", allowed_agent_ids: ["agent-a"] });
    if (path.endsWith("/projects/project-space-bot")) return Response.json({ id: "project-space-bot", role: "space", default_agent_id: "agent-a", allowed_agent_ids: ["agent-a"] });
    if (path === "/internal/worker-preferences") return Response.json({ space_limits: { max_workers: 3, allowed_model_tiers: null }, project_limits: null, user_preferences: null });
    if (path.endsWith("/model-policy")) return Response.json({ policy: null });
    if (path === "/internal/pricing-catalog") return Response.json({ external_revenue_cut: { enabled: false } });
    if (path === "/internal/business-subscription-status") return Response.json({ gated: false, active: true, reason: "" });
    if (path.endsWith("/assistant-access")) return Response.json({ effective_role: "editor" });
    return Response.json({ ok: true, spent_today: 0 });
  } };
  const billingWorker = { async fetch(request: Request) {
    const path = new URL(request.url).pathname;
    if (path === "/billing/usage") {
      usageRequests.push(await request.clone().json() as Record<string, unknown>);
      return billing.fetch(request, { PLATFORM_DB: billingDb, PLATFORM_SECRET: secret,
        QUOTA_CACHE: { get: async () => null, put: async () => {}, delete: async () => {} }, BILLING_EVENTS: { send: async () => {} },
      } as never, { waitUntil() {} } as never);
    }
    if (path === "/internal/usage/llm-tokens/check") return Response.json({ plan_tier: "free" });
    if (path.endsWith("/reservations/trim") || path.endsWith("/reservations/release")) return Response.json({ ok: true });
    throw new Error(`unexpected_billing_path:${path}`);
  } };
  const gateway = { async fetch() {
    modelCalls++;
    const status = responses.shift() ?? 200;
    if (status !== 200) return Response.json({ error: { message: "synthetic upstream unavailable" } }, { status });
    return Response.json({ choices: [{ message: { content: "synthetic answer" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
  } };
  const agent = new NaelaoAgentDO({ storage, id: { toString: () => "script-usage-agent" }, waitUntil() {} } as never, {
    ENVIRONMENT: "test", PLATFORM_SECRET: secret, OPENROUTER_API_KEY: "synthetic-key", MODEL_GATEWAY: gateway, SCRIPTS_R2: bucket,
    SPACES_WORKER: spaces, BILLING_WORKER: billingWorker,
  } as never);
  return { agent, storage, bucket, billingDb, usageRequests, spaceSpendRequests, get modelCalls() { return modelCalls; } };
}

async function invoke(run: ReturnType<typeof makeRun>) {
  const response = await run.agent.fetch(new Request("http://agent-do/script/run", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ goal: "answer this", spaceId: "space-a", agentId: "agent-a", tenantId: "org-a", userId: "user-a", sessionId: "session-a", runId: "run-a",
      model: DEFAULT_WORKING_MODEL, openRouterCapabilityEvidence: evidence }),
  }));
  return { response, body: await response.json() as Record<string, unknown> };
}

describe("public script run usage composition", () => {
  it("retries an ordinary 502 once, reserves project spend once, writes one Billing usage row, and dedupes replay", async () => {
    const run = makeRun([502, 200]);
    await writeAgentConfig(run.bucket, "space-a", "agent-a", { agentsMd: "# Agent", systemPrompt: "plain", scripts: { prebuilt: [], agent_scripts: "auto", startup_observe: "observe_filesystem" }, skills: { skills: [] } });
    const first = await invoke(run);
    expect(first.response.status).toBe(200);
    expect(run.modelCalls).toBe(2);
    expect(run.spaceSpendRequests.filter(request => request.action === "reserve")).toHaveLength(1);
    expect(run.usageRequests).toHaveLength(1);
    expect(run.usageRequests[0]).toMatchObject({ event_type: "project_llm_tokens", run_id: "run-a", quantity: 12, unit: "tokens" });
    expect(run.usageRequests[0].rate_card_version).toMatch(/^openrouter-list-/);
    expect(run.billingDb.db.prepare("SELECT COUNT(*) AS count FROM usage_events WHERE run_id='run-a'").get()).toEqual({ count: 1 });

    const replay = await invoke(run);
    expect(replay.response.status).toBe(200);
    expect(run.modelCalls).toBe(2);
    expect(run.spaceSpendRequests.filter(request => request.action === "reserve")).toHaveLength(1);
    expect(run.usageRequests).toHaveLength(1);
    expect(run.billingDb.db.prepare("SELECT COUNT(*) AS count FROM usage_events WHERE run_id='run-a'").get()).toEqual({ count: 1 });
  });

  it("bounds repeated 502s, persists a self-clearing interruption, and makes replay effect-free", async () => {
    const run = makeRun([502, 502, 502, 502]);
    await writeAgentConfig(run.bucket, "space-a", "agent-a", { agentsMd: "# Agent", systemPrompt: "plain", scripts: { prebuilt: [], agent_scripts: "auto", startup_observe: "observe_filesystem" }, skills: { skills: [] } });
    const first = await invoke(run);
    expect(first.response.status).toBe(200);
    expect(run.modelCalls).toBe(3);
    expect(run.spaceSpendRequests.filter(request => request.action === "reserve")).toHaveLength(1);
    expect(run.usageRequests).toHaveLength(0);
    expect(run.billingDb.db.prepare("SELECT COUNT(*) AS count FROM usage_events WHERE run_id='run-a'").get()).toEqual({ count: 0 });
    expect(run.billingDb.db.prepare("SELECT COUNT(*) AS count FROM credit_ledger WHERE entry_type='debit'").get()).toEqual({ count: 0 });
    expect(run.storage.sql.exec("SELECT run_id,status FROM interrupted_runs WHERE session_id='session-a'").toArray()).toEqual([{ run_id: "run-a", status: "open" }]);
    const cardResponse = await run.agent.fetch(new Request("http://agent-do/script/interrupted?sessionId=session-a"));
    const card = await cardResponse.json() as { interrupted?: Record<string, unknown> };
    expect(card.interrupted).toMatchObject({ run_id: "run-a", clears_on_its_own: true });

    await invoke(run);
    expect(run.modelCalls).toBe(3);
    expect(run.spaceSpendRequests.filter(request => request.action === "reserve")).toHaveLength(1);
    expect(run.usageRequests).toHaveLength(0);
    expect(run.billingDb.db.prepare("SELECT COUNT(*) AS count FROM usage_events WHERE run_id='run-a'").get()).toEqual({ count: 0 });
    expect(run.storage.sql.exec("SELECT run_id,status FROM interrupted_runs WHERE session_id='session-a'").toArray()).toEqual([{ run_id: "run-a", status: "open" }]);
  });
});
