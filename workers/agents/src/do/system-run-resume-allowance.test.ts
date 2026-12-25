import { describe, expect, it, vi } from "vitest";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

function fixture(billing: number, extra: Record<string, string> = {}) {
  const statusUpdates: string[] = [];
  const row = {
    approval_id: "approval-a", run_id: "run-a", space_id: "space-a", tenant_id: "tenant-a", agent_id: "naelao-agent",
    session_id: null, project_id: "bot-a", user_id: "owner-a", caller_role: null, model: null,
    goal: "send the weekly report", action_name: "mcp.call", action_input_json: "{}", approval_policy_fingerprint: "policy-a",
    steps_json: "[]", deliberation_round: "0", status: "suspended", delegation_json: null,
    context_json: JSON.stringify({ trigger: "scheduled_job", service_identity_id: "scheduled_job:job-a", authorization_revision: "2026-12-23T00:00:00.000Z" }),
  };
  const sql = {
    exec(query: string) {
      if (query.includes("SELECT * FROM suspended_runs")) return { toArray: () => [{ ...row, ...extra }] };
      if (query.includes("RETURNING approval_id")) return { toArray: () => [{ approval_id: "approval-a" }] };
      if (query.includes("UPDATE suspended_runs SET status")) statusUpdates.push(query.match(/SET status\s*=\s*'([^']+)'/)?.[1] ?? "unknown");
      return { toArray: () => [] };
    },
  };
  const paths: string[] = [];
  const env = {
    PLATFORM_SECRET: "test-secret",
    BILLING_WORKER: { fetch: async (request: Request) => { paths.push(new URL(request.url).pathname.split("/").pop()!); return Response.json({ error_code: "quota_exceeded" }, { status: billing }); } },
    HITL_APPROVAL_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async () => Response.json({ status: "approved", kind: "approval", run_id: extra.run_id ?? "run-a", tool_name: "mcp.call", tool_input: "{}" }) }) },
  };
  const agent = new NaelaoAgentDO({ storage: { sql, get: async () => undefined, put: async () => undefined }, id: { toString: () => "agent-do" } } as never, env as never);
  const run = vi.fn(async (..._args: unknown[]) => Response.json({ result: { ok: true } }));
  (agent as unknown as { handleScriptRun: typeof run }).handleScriptRun = run;
  const resume = () => (agent as unknown as { handleResumeRun(request: Request): Promise<Response> }).handleResumeRun(new Request("http://agent/script/resume", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalId: "approval-a" }) }));
  return { agent, resume, run, statusUpdates, paths };
}

describe("D10.8.6: a paused scheduled run needs a new plan hold to continue", () => {
  it("does not continue when the plan has no room, and stays resumable", async () => {
    const f = fixture(402);
    const response = await f.resume();
    expect(await response.clone().json()).toMatchObject({ reason: "quota_exceeded" });
    expect(response.status).toBe(402);
    expect(f.run).not.toHaveBeenCalled();
    expect(f.statusUpdates.at(-1)).toBe("suspended");
  });

  it("hands the new hold to the continuation and releases it if the run never settles it", async () => {
    const f = fixture(200);
    await f.resume();
    expect(f.run.mock.calls[0]![2]).toMatchObject({ tenantId: "tenant-a", reservationId: expect.stringMatching(/:allowance$/) });
    expect(f.paths).toEqual(["reserve", "release"]);
  });
});

describe("D10.8.6: board wakes and budget raises", () => {
  it("holds plan allowance for a resumed board wake", async () => {
    const f = fixture(402, { run_id: "blackboard-1", context_json: "" });
    expect((await f.resume()).status).toBe(402);
    expect(f.run).not.toHaveBeenCalled();
  });

  it("holds it for an automation goal resumed after a budget raise, and keeps the goal held when refused", async () => {
    const record = { parentRunId: "p", resumedRunId: "p:budget-resume:1", objective: "report", tasks: [],
      context: { tenantId: "tenant-a", spaceId: "space-a", projectId: "bot-a" } };
    const resumeBudget = (f: ReturnType<typeof fixture>, context = record.context) =>
      (f.agent as unknown as { resumeBudgetHeldGoal(r: unknown): Promise<void> }).resumeBudgetHeldGoal({ ...record, context });
    const refused = fixture(402);
    await resumeBudget(refused);
    expect(refused.run).not.toHaveBeenCalled();
    const allowed = fixture(200);
    await resumeBudget(allowed);
    expect(allowed.run.mock.calls[0]![2]).toMatchObject({ reservationId: "p:budget-resume:1:allowance" });
    expect(allowed.paths).toEqual(["reserve", "release"]);
    // A person's run is metered per model call instead.
    const person = fixture(402);
    await resumeBudget(person, { ...record.context, callerRole: "product_end_user" } as never);
    expect(person.run).toHaveBeenCalled();
  });
});

describe("a run paused in a chat app", () => {
  it("sends the answer it reaches after the approval back to that chat", async () => {
    const chat = { channel: "telegram", to: "42", signature: "s" };
    const f = fixture(200, { channel_json: JSON.stringify(chat) });
    const sent = vi.fn(async (..._args: unknown[]) => true);
    (f.agent as unknown as { sendChannelReply: typeof sent }).sendChannelReply = sent;
    f.run.mockImplementation(async () => Response.json({ result: { ok: true, output: "The page says hello." } }));
    await f.resume();
    expect(await (f.run.mock.calls[0]![0] as Request).json()).toMatchObject({ channelUpdates: chat });
    expect(sent.mock.calls[0]![0]).toMatchObject({ channel: "telegram", to: "42", text: "The page says hello." });
  });
});
