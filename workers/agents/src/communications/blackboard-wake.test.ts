import { describe, expect, it, vi } from "vitest";
import { sweepBlackboardWakes } from "./blackboard-wake.js";
import type { AgentsEnv } from "../index.js";
const { access } = vi.hoisted(() => ({ access: vi.fn(async () => true) }));
vi.mock("./core.js", () => ({ scopeAccess: access }));
const allowance = vi.hoisted(() => ({ reserve: vi.fn(async (_env: unknown, input: { runId: string }): Promise<unknown> => ({ ok: true, reservationId: `${input.runId}:allowance` })), release: vi.fn(async () => {}) }));
vi.mock("../scheduled-job-consumer.js", () => ({ reserveScheduledRunAllowance: allowance.reserve, releaseScheduledRunAllowance: allowance.release }));
function fixture() {
  const updates: unknown[][] = [];
  const row={tenant_id:"t",space_id:"s",project_id:"p",event_id:"request:pending"};
  const db={prepare:(sql:string)=>({bind:(...args:unknown[])=>({run:async()=>{if(sql.startsWith("UPDATE space_blackboard_wakes SET status=?,")) updates.push(args);return {meta:{changes:1}};},all:async()=>({results:[row]}),first:async()=>({authorized_user_id:"owner"})})})};
  return { env:{ PLATFORM_DB:db } as unknown as AgentsEnv, updates };
}
describe("blackboard project wakes",()=>{
  it("checks current project authority and dispatches an untrusted event in project scope",async()=>{
    access.mockResolvedValueOnce(true); const f=fixture(); const wake=vi.fn(async(_input:unknown)=>Response.json({result:{ok:true}}));
    await sweepBlackboardWakes(f.env,wake,100);
    expect(wake).toHaveBeenCalledOnce();
    expect(wake.mock.calls[0]![0]).toMatchObject({projectId:"p",userId:"owner"});
    expect(f.updates[0]![0]).toBe("completed");
  });
  it("holds an HTTP-accepted AgentDO run when the script result failed or needs approval",async()=>{
    access.mockResolvedValueOnce(true); const failed=fixture();
    await sweepBlackboardWakes(failed.env,async()=>Response.json({result:{ok:false,error:"model unavailable"}}),100);
    expect(failed.updates[0]![0]).toBe("held");

    access.mockResolvedValueOnce(true); const approval=fixture();
    await sweepBlackboardWakes(approval.env,async()=>Response.json({result:{ok:true},deferred_approvals:[{id:"approval-1"}]}),100);
    expect(approval.updates[0]![0]).toBe("held");

    access.mockResolvedValueOnce(true); const toolFailure=fixture();
    await sweepBlackboardWakes(toolFailure.env,async()=>Response.json({
      result:{ok:true,text:"I could not complete the requested operation."},
      steps_completed:[{name:"engine.plan_and_delegate_goal",ok:false,error:"task status publication failed"}],
    }),100);
    expect(toolFailure.updates[0]![0]).toBe("held");
  });
  it("holds on revoked authority and retries a busy assistant",async()=>{
    const denied=fixture(); access.mockResolvedValueOnce(false); const noWake=vi.fn();
    await sweepBlackboardWakes(denied.env,noWake,100);
    expect(noWake).not.toHaveBeenCalled(); expect(denied.updates[0]![0]).toBe("held");
    const busy=fixture(); access.mockResolvedValueOnce(true);
    await sweepBlackboardWakes(busy.env,async()=>Response.json({reason:"assistant_busy"},{status:409}),100);
    expect(busy.updates[0]![0]).toBe("pending");
  });

  it("does not wake a bot the plan has no room for, and hands the hold to the accepted run (D10.8.6)",async()=>{
    allowance.reserve.mockResolvedValueOnce({ok:false,refused:true,errorCode:"quota_exceeded"}); access.mockResolvedValueOnce(true);
    const refused=fixture(); const never=vi.fn(); await sweepBlackboardWakes(refused.env,never,100);
    expect(never).not.toHaveBeenCalled(); expect(refused.updates[0]![0]).toBe("held");
    access.mockResolvedValueOnce(true); const ran=vi.fn(async(_input:unknown)=>Response.json({result:{ok:true}}));
    allowance.release.mockClear(); await sweepBlackboardWakes(fixture().env,ran,100);
    expect(ran.mock.calls[0]![0]).toMatchObject({allowanceReservationId:expect.stringMatching(/^blackboard-[0-9a-f]{64}:allowance$/)});
    expect(allowance.release).not.toHaveBeenCalled();
  });
});
