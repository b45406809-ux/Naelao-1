// The one-off removal of steps saved before secrets were hidden: staging only, saved steps only.
import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

function setup(environment?: string) {
  const storage = createDOStorage();
  const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent-do" }, waitUntil: () => undefined } as never,
    { PLATFORM_SECRET: "made-up", ...(environment ? { ENVIRONMENT: environment } : {}) } as never);
  (agent as unknown as { ensureInit(): void }).ensureInit();
  for (const [id, ts] of [["old", 100], ["new", 900]] as const) {
    storage.sql.exec("INSERT INTO run_traces (run_id, seq, phase, ts) VALUES (?, 0, 'run', ?)", id, ts);
    storage.sql.exec("INSERT INTO run_stream (run_id, seq, step_json, ts) VALUES (?, 0, '{}', ?)", id, ts);
  }
  storage.sql.exec("INSERT INTO run_state (run_id, session_id, status, started_at, updated_at) VALUES ('old', 's', 'completed', 100, 100)");
  const call = async (body: unknown) => {
    const response = await agent.fetch(new Request("http://agent/internal/staging/old-run-steps", { method: "POST", body: JSON.stringify(body) }));
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const runs = (table: string) => storage.sql.exec(`SELECT run_id FROM ${table} ORDER BY run_id`).toArray().map((row) => (row as { run_id: string }).run_id);
  return { call, runs };
}

describe("old saved steps", () => {
  it.each([undefined, "production", "development"])("refuses outside staging (%s)", async (environment) => {
    const { call, runs } = setup(environment);
    expect((await call({ before: 500, apply: true })).status).toBe(403);
    expect(runs("run_traces")).toEqual(["new", "old"]);
  });

  it("counts without deleting, then deletes only steps older than the cut-off", async () => {
    const { call, runs } = setup("staging");
    expect(await call({ before: 500 })).toEqual({ status: 200, body: { run_traces: 1, run_stream: 1, deleted: false } });
    expect(runs("run_traces")).toEqual(["new", "old"]);
    expect((await call({ before: 500, apply: true })).body).toMatchObject({ deleted: true });
    expect(runs("run_traces")).toEqual(["new"]);
    expect(runs("run_stream")).toEqual(["new"]);
    expect(runs("run_state")).toEqual(["old"]);
  });

  it("needs a cut-off in the past", async () => {
    const { call } = setup("staging");
    for (const before of [undefined, 0, Date.now() + 60_000]) expect((await call({ before, apply: true })).status).toBe(400);
  });
});
