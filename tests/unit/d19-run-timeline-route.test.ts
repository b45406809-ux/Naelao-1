// D19.M1.2 / D19.8.5: the timeline is read from the DO's existing run_traces rows (one writer), with
// model, provider, cost, TTFT and error_code, paged.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import type { TraceStep } from "../../workers/agents/src/script-engine/types.js";
import { validateRunTimeline, type RunTimeline } from "../../packages/analytics-schema/src/index.js";
import { createDOStorage } from "./helpers/sqlite-do-shim.js";

type Internals = {
  ensureInit(): void;
  persistRunTrace(runId: string, tenantId: string, trace: TraceStep[]): void;
  finishLiveRun(runId: string, terminal: Record<string, unknown>): void;
  fetch(request: Request): Promise<Response>;
};

const t0 = Date.parse("2026-12-31T10:00:00.000Z");
const TRACE: TraceStep[] = [
  { seq: 0, phase: "observe", duration_ms: 5, ts: t0 + 5 },
  { seq: 1, phase: "reason", detail: "run", duration_ms: 900, ts: t0 + 905, input_tokens: 120, output_tokens: 40,
    model: "openrouter/z-ai/glm-5.3-flash", provider: "DeepInfra", cost_usd: 0.000035, ttft_ms: 310 },
  { seq: 2, phase: "run", name: "calendar.list", duration_ms: 200, ok: false, ts: t0 + 1105,
    detail: '{"error_code":"tool_failed","message":"no"}' },
];

function makeAgent(): Internals {
  const agent = new NaelaoAgentDO({ storage: createDOStorage(), id: { toString: () => "agent-do" } } as never,
    { PLATFORM_SECRET: "test" } as never) as unknown as Internals;
  agent.ensureInit();
  return agent;
}

async function get(agent: Internals, path: string): Promise<RunTimeline> {
  const response = await agent.fetch(new Request(`http://agent-do${path}`, { headers: { "x-naelao-tenant-id": "tenant-a" } }));
  expect(response.status).toBe(200);
  return await response.json() as RunTimeline;
}

describe("run timeline route (D19.8.5)", () => {
  it("builds a schema-valid timeline from run_traces with model, provider, cost, TTFT and error_code", async () => {
    const agent = makeAgent();
    agent.persistRunTrace("run-1", "tenant-a", TRACE);
    agent.finishLiveRun("run-1", { status: "completed" });
    const timeline = await get(agent, "/runs/run-1/timeline?space_id=space-a");
    expect(validateRunTimeline(timeline)).toEqual([]);
    expect(timeline).toMatchObject({ runId: "run-1", tenantId: "tenant-a", spaceId: "space-a", outcome: "completed",
      startedAt: "2026-12-31T10:00:00.000Z" });
    expect(timeline.steps[1]).toMatchObject({ kind: "model_call", model: "openrouter/z-ai/glm-5.3-flash", provider: "DeepInfra",
      costUsdMicro: 35, ttftMs: 310, tokensIn: 120, tokensOut: 40 });
    expect(timeline.steps[2]).toMatchObject({ kind: "tool_call", name: "calendar.list", status: "error", errorCode: "tool_failed" });
    expect(timeline.totals).toMatchObject({ steps: 3, modelCalls: 1, toolCalls: 1, errors: 1, costUsdMicro: 35 });
  });

  it("keeps the outcome after the short-lived run_state row is gone, and reports a stop as cancelled", async () => {
    const storage = createDOStorage();
    const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent-do" } } as never,
      { PLATFORM_SECRET: "test" } as never) as unknown as Internals;
    agent.ensureInit();
    agent.persistRunTrace("run-2", "tenant-a", TRACE);
    agent.finishLiveRun("run-2", { status: "failed", error: "Stopped by you", error_code: "user_cancelled" });
    storage.sql.exec("DELETE FROM run_state");
    expect((await get(agent, "/runs/run-2/timeline?space_id=s")).outcome).toBe("cancelled");
  });

  it("pages, and an unknown run has no steps", async () => {
    const agent = makeAgent();
    agent.persistRunTrace("run-3", "tenant-a", TRACE);
    const page = await get(agent, "/runs/run-3/timeline?space_id=s&offset=1&limit=1");
    expect(page.page).toEqual({ offset: 1, limit: 1, total: 3, nextOffset: 2 });
    expect(page.steps.map((s) => s.index)).toEqual([1]);
    expect((await get(agent, "/runs/nope/timeline?space_id=s")).page.total).toBe(0);
  });

  it("the public route sits beside /trace with the same tenant, membership and space checks", () => {
    const index = readFileSync(join(__dirname, "../../workers/agents/src/index.ts"), "utf8");
    const start = index.indexOf('"/spaces/:spaceId/sessions/:sessionId/agent/runs/:runId/timeline"');
    expect(start).toBeGreaterThan(0);
    const route = index.slice(start, start + 2500);
    expect(route).toContain("requireVerifiedTenant(c)");
    expect(route).toContain("requireEndUserSpaceMembership(c, spaceId)");
    expect(route).toContain("SELECT id FROM spaces WHERE id = ? AND tenant_id = ?");
  });
});
