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
