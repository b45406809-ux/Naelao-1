// 11.G2: an agent DO's chat transcripts and run history are part of one person's export and account erasure.
import { describe, expect, it } from "vitest";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

const SECRET = "transcript-test-secret";

async function seeded() {
  const storage = createDOStorage();
  const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent" }, waitUntil: () => undefined } as never, { PLATFORM_SECRET: SECRET } as never);
  await agent.fetch(new Request("http://agent/initialize"));
  const run = (query: string, ...params: unknown[]) => storage.sql.exec(query, ...params);
  for (const [id, user, word] of [["r-alex", "alex", "ALEX"], ["r-sam", "sam", "SAM"]]) {
    run("INSERT INTO run_state (run_id, session_id, status, partial_answer, started_at, updated_at) VALUES (?, 's', 'done', ?, 1, 1)", id, `${word}-ANSWER`);
    run("INSERT INTO run_stream (run_id, seq, step_json, ts) VALUES (?, 1, ?, 1)", id, `{"x":"${word}-STEP"}`);
    run("INSERT INTO run_traces (run_id, seq, phase, output, ts) VALUES (?, 1, 'tool', ?, 1)", id, `${word}-TRACE`);
    run(`INSERT INTO interrupted_runs (run_id, space_id, tenant_id, agent_id, session_id, user_id, goal, reason, created_at)
      VALUES (?, 's1', 't1', 'a', 's', ?, ?, 'x', 1)`, id, user, `${word}-GOAL`);
  }
  run("INSERT INTO conversation_summaries (session_id, summary, covered_messages, updated_at) VALUES ('s', 'CHAT-SUMMARY', 1, 'now')");
  const ask = async (action: "export" | "erase", runs: boolean) => (await agent.fetch(await signInternalRequest(new Request("http://agent-do/internal/session-memory", {
    method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-internal-token": await mintInternalToken(SECRET, "t1") },
    body: JSON.stringify({ tenantId: "t1", userId: "alex", action, own: runs, runs }),
  }), SECRET))).text();
  const left = () => ["run_state", "run_stream", "run_traces", "interrupted_runs", "conversation_summaries"]
    .flatMap((table) => run(`SELECT * FROM ${table}`).toArray()).map((row) => JSON.stringify(row)).join();
  return { ask, left };
}

describe("agent transcripts", () => {
  it("are all exported and erased from a chat that is the person's alone", async () => {
    const { ask, left } = await seeded();
    const out = await ask("export", true);
    for (const text of ["ALEX-ANSWER", "ALEX-STEP", "ALEX-TRACE", "ALEX-GOAL", "CHAT-SUMMARY"]) expect(out).toContain(text);
    await ask("erase", true);
    expect(left()).toBe("");
  });

  it("elsewhere, only the runs recorded as the person's", async () => {
    const { ask, left } = await seeded();
    const out = await ask("export", false);
    for (const text of ["ALEX-ANSWER", "ALEX-STEP", "ALEX-TRACE", "ALEX-GOAL"]) expect(out).toContain(text);
    expect(out).not.toMatch(/SAM-|CHAT-SUMMARY/);
    await ask("erase", false);
    expect(left()).not.toContain("ALEX-");
    for (const text of ["SAM-ANSWER", "SAM-STEP", "SAM-TRACE", "SAM-GOAL", "CHAT-SUMMARY"]) expect(left()).toContain(text);
  });
});

// Runs that finish normally leave no suspended/interrupted row, so the run rows themselves must name the person.
describe("runs that finished normally", () => {
  async function ran() {
    const storage = createDOStorage();
    const kv = new Map<string, unknown>();
    Object.assign(storage, {
      get: async (key: string) => kv.get(key),
      put: async (key: string, value: unknown) => { kv.set(key, value); },
      delete: async (key: string) => kv.delete(key),
      list: async ({ prefix }: { prefix: string }) => new Map([...kv].filter(([key]) => key.startsWith(prefix))),
    });
    const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent" }, waitUntil: () => undefined } as never, { PLATFORM_SECRET: SECRET } as never);
    await agent.fetch(new Request("http://agent/initialize"));
    const internals = agent as unknown as {
      openDurableRun(runId: string, sessionId: string, userId?: string): void;
      persistRunTrace(runId: string, tenantId: string, trace: unknown[], userId?: string): void;
    };
    const run = (query: string, ...params: unknown[]) => storage.sql.exec(query, ...params);
    for (const [id, user, word] of [["r-alex", "alex", "ALEX"], ["r-sam", "sam", "SAM"]] as const) {
      internals.openDurableRun(id, "s", user);
      internals.openDurableRun(id, "s"); // a progress reporter reopens the run without naming anyone
      internals.persistRunTrace(id, "t1", [{ seq: 1, phase: "run", name: "tool", ok: true, output: `${word}-TRACE`, ts: 1 }], user);
      run("INSERT INTO run_stream (run_id, seq, step_json, ts) VALUES (?, 1, ?, 1)", id, `{"x":"${word}-STEP"}`);
      run("INSERT INTO sub_agents (id, parent_run_id, goal, status, created_at, updated_at) VALUES (?, ?, 'g', 'done', 1, 1)", `w-${id}`, id);
      run("UPDATE sub_agents SET result = ? WHERE id = ?", `${word}-WORKER`, `w-${id}`);
      kv.set(`background-goal:g-${user}`, { goalId: `g-${user}`, userId: user, objective: `${word}-OBJECTIVE` });
      run("INSERT INTO run_wal (run_id, tool_name, tool_args) VALUES (?, 't', ?)", `g-${user}`, `${word}-GOALRUN`);
    }
    run("INSERT INTO run_traces (run_id, seq, phase, output, ts) VALUES ('r-old', 1, 'run', 'OLD-TRACE', 1)");
    const ask = async (action: "export" | "erase", whole = false) => (await agent.fetch(await signInternalRequest(new Request("http://agent-do/internal/session-memory", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-internal-token": await mintInternalToken(SECRET, "t1") },
      body: JSON.stringify({ tenantId: "t1", userId: "alex", action, own: whole, runs: whole }),
    }), SECRET))).text();
    const left = () => ["run_state", "run_stream", "run_traces", "sub_agents", "run_wal"]
      .flatMap((table) => run(`SELECT * FROM ${table}`).toArray()).map((row) => JSON.stringify(row)).join() + JSON.stringify([...kv]);
    return { ask, left, kv };
  }
  const WORDS = ["TRACE", "STEP", "WORKER", "OBJECTIVE", "GOALRUN"];

  it("are exported and erased for the person who asked for them, and no one else", async () => {
    const { ask, left } = await ran();
    const out = await ask("export");
    for (const word of WORDS) expect(out).toContain(`ALEX-${word}`);
    expect(out).not.toMatch(/SAM-|OLD-/);
    await ask("erase");
    expect(left()).not.toContain("ALEX-");
    for (const word of WORDS) expect(left()).toContain(`SAM-${word}`);
    expect(left()).toContain("OLD-TRACE");
  });

  it("drops every background goal from a DO that is the person's alone", async () => {
    const { ask, kv } = await ran();
    await ask("erase", true);
    expect([...kv.keys()].filter((key) => key.startsWith("background-goal:"))).toEqual([]);
  });

  it("records the verified requester on a run started through /script/run", async () => {
    const storage = createDOStorage();
    const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent" }, waitUntil: () => undefined } as never, { PLATFORM_SECRET: SECRET } as never);
    await agent.fetch(new Request("http://agent-do/script/run", { method: "POST", headers: { "content-type": "application/json", "x-naelao-user-id": "alex" },
      body: JSON.stringify({ goal: "hello", spaceId: "s1", tenantId: "t1", agentId: "a", projectId: "p1", sessionId: "s", runId: "r1" }) })).catch(() => undefined);
    expect(storage.sql.exec("SELECT user_id FROM run_state WHERE run_id = 'r1'").toArray()).toEqual([{ user_id: "alex" }]);
    for (const row of storage.sql.exec("SELECT user_id FROM run_traces WHERE run_id = 'r1'").toArray()) expect(row).toEqual({ user_id: "alex" });
  });

  it("an object that has not run since the column was added is left alone", async () => {
    const storage = createDOStorage();
    storage.sql.exec("CREATE TABLE run_traces (run_id TEXT, seq INTEGER, output TEXT)");
    storage.sql.exec("INSERT INTO run_traces VALUES ('r', 1, 'OLD')");
    const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent" }, waitUntil: () => undefined } as never, { PLATFORM_SECRET: SECRET } as never);
    const response = await agent.fetch(await signInternalRequest(new Request("http://agent-do/internal/session-memory", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-internal-token": await mintInternalToken(SECRET, "t1") },
      body: JSON.stringify({ tenantId: "t1", userId: "alex", action: "erase" }),
    }), SECRET));
    expect(response.status).toBe(200);
    expect(storage.sql.exec("SELECT * FROM run_traces").toArray()).toHaveLength(1);
  });
});

describe("goal journals", () => {
  const H = { alex: "a".repeat(64), sam: "b".repeat(64), old: "c".repeat(64) };
  async function planned() {
    const storage = createDOStorage();
    const kv = new Map<string, unknown>();
    Object.assign(storage, {
      delete: async (key: string) => kv.delete(key),
      list: async ({ prefix }: { prefix: string }) => new Map([...kv].filter(([key]) => key.startsWith(prefix))),
      get: async (key: string) => kv.get(key),
    });
    const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent" }, waitUntil: () => undefined } as never, { PLATFORM_SECRET: SECRET } as never);
    await agent.fetch(new Request("http://agent/initialize"));
    const run = (query: string, ...params: unknown[]) => storage.sql.exec(query, ...params);
    for (const [user, hash] of Object.entries(H)) {
      const word = user.toUpperCase(), key = `goal-dag:${hash}`;
      run("INSERT INTO goal_dag_journals (journal_key, journal_json, updated_at, user_id) VALUES (?, ?, 1, ?)", key, `{"x":"${word}-JOURNAL"}`, user === "old" ? null : user);
      run(`INSERT INTO goal_budget_resumes (parent_run_id, journal_key, objective, tasks_json, context_json, status, created_at, updated_at)
        VALUES (?, ?, ?, '[]', '{}', 'held', 1, 1)`, `p-${user}`, key, `${word}-OBJECTIVE`);
      run("INSERT INTO goal_credit_reservations (reservation_id, journal_key, task_id, estimated_credits, status, created_at, updated_at) VALUES (?, ?, 't', 1, 'held', 1, 1)", `c-${word}-CREDIT`, key);
      kv.set(`goal-activity:metadata:${hash}`, { actorId: user, tasks: [{ title: `${word}-TITLE` }] });
      kv.set(`task-blackboard:messages:${hash}`, [{ text: `${word}-MESSAGE` }]);
      kv.set(`task-blackboard:scope:${hash}`, { actorId: user, note: `${word}-SCOPE` });
      kv.set(`goal-task-communication:${hash}`, [{ senderId: `${word}-EDGE` }]);
      kv.set(`goal-activity:actor-index:s1:${user}`, [hash]);
    }
    const ask = async (action: "export" | "erase", whole = false) => (await agent.fetch(await signInternalRequest(new Request("http://agent-do/internal/session-memory", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-internal-token": await mintInternalToken(SECRET, "t1") },
      body: JSON.stringify({ tenantId: "t1", userId: "alex", action, own: whole, runs: whole }),
    }), SECRET))).text();
    const left = () => ["goal_dag_journals", "goal_budget_resumes", "goal_credit_reservations"]
      .flatMap((table) => run(`SELECT * FROM ${table}`).toArray()).map((row) => JSON.stringify(row)).join() + JSON.stringify([...kv]);
    return { ask, left, kv };
  }

  it("are exported and erased for the person they name, and no one else", async () => {
    const { ask, left, kv } = await planned();
    const out = await ask("export");
    for (const word of ["JOURNAL", "OBJECTIVE", "TITLE", "MESSAGE"]) expect(out).toContain(`ALEX-${word}`);
    expect(out).not.toMatch(/SAM-|OLD-/);
    await ask("erase");
    expect(left()).not.toMatch(/ALEX-|:alex/);
    expect([...kv.keys()].filter((key) => key.includes(H.alex))).toEqual([]);
    for (const word of ["SAM", "OLD"]) for (const part of ["JOURNAL", "OBJECTIVE", "CREDIT", "TITLE", "MESSAGE", "SCOPE", "EDGE"]) expect(left()).toContain(`${word}-${part}`);
  });

  it("all go from a DO that is the person's alone, named or not", async () => {
    const { ask, left, kv } = await planned();
    kv.set(`goal-dag:${"d".repeat(64)}`, { x: "KV-JOURNAL" });
    const out = await ask("export", true);
    for (const text of ["OLD-JOURNAL", "KV-JOURNAL"]) expect(out).toContain(text);
    await ask("erase", true);
    expect(left()).toBe("[]");
  });
});
