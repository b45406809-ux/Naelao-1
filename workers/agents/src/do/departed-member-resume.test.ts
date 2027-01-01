// A paused run never continues for someone who is no longer in the Space, whoever approved it.
import { describe, expect, it, vi } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

const resume = async (left: boolean, member: boolean) => {
  const storage = createDOStorage();
  const decided: string[] = [];
  const agent = new NaelaoAgentDO({ storage, id: { toString: () => "do" }, waitUntil: (work: Promise<unknown>) => void work } as never, {
    PLATFORM_SECRET: "secret",
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({ first: async () => (sql.includes("audit_log") ? left : member) ? { 1: 1 } : null,
      all: async () => ({ results: [] }), run: async () => ({}) }) }) },
    HITL_APPROVAL_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
      decided.push(new URL(request.url).pathname);
      return Response.json({ status: "approved", kind: "approval", run_id: "run", tool_name: "write_file", tool_input: "{}" });
    } }) },
  } as never);
  await agent.fetch(new Request("http://agent/fixture-init"));
  storage.sql.exec(`INSERT INTO suspended_runs (approval_id,run_id,space_id,tenant_id,agent_id,session_id,user_id,goal,action_name,action_input_json,created_at)
    VALUES ('a','run','space','tenant','agent','chat','person','g','write_file','{}','2027-01-01')`);
  const ran = vi.fn(async () => Response.json({ ok: true }));
  (agent as unknown as { handleScriptRun: unknown }).handleScriptRun = ran;
  const response = await (agent as unknown as { handleResumeRun(request: Request): Promise<Response> })
    .handleResumeRun(new Request("http://agent/script/resume", { method: "POST", body: JSON.stringify({ approvalId: "a" }) }));
  const status = storage.sql.exec("SELECT status FROM suspended_runs").toArray()[0] as { status: string };
  return { response, ran, status: status.status };
};

describe("resume for someone who left the Space", () => {
  it("is stopped", async () => {
    const { response, ran, status } = await resume(true, false);
    expect(response.status).toBe(409);
    expect(status).toBe("stale");
    expect(ran).not.toHaveBeenCalled();
  });

  it("continues for a member, someone who rejoined, and someone who was never a member", async () => {
    for (const [left, member] of [[false, true], [true, true], [false, false]] as const) {
      expect((await resume(left, member)).status).not.toBe("stale");
    }
  });
});
