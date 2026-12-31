import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { getDOName } from "@naelao/crypto";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim.js";
import { TaskDO } from "./do/TaskDO.js";
import { AgentTaskWorkflow, agentTaskDispatchHeaders } from "./workflows/AgentTaskWorkflow.js";
import { app } from "./index.js";

const secret = "run-route-agent-do-key-secret";
const spaceId = "space-a", tenantId = "tenant-a", userId = "user-a", sessionId = "thread-1";

type AgentReply = (name: string, request: Request) => Response | Promise<Response>;

async function harness(options: { agentDoKey?: string; tenant?: string; session?: string; agent?: AgentReply } = {}) {
  const storage = Object.assign(createDOStorage(), { getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {} });
  const taskDo = new TaskDO({ storage, waitUntil: () => {} } as never);
  const call = (path: string, method = "GET", body?: unknown) => taskDo.fetch(new Request(`http://task${path}`, {
    method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  await call("/tasks", "POST", { id: "task-1", space_id: spaceId, session_id: options.session ?? sessionId, tenant_id: options.tenant ?? tenantId, goal: "Do the work",
    ...(options.agentDoKey ? { agent_do_key: options.agentDoKey } : {}) });
  const agentCalls: Array<{ name: string; call: string }> = [];
  const agent: AgentReply = options.agent ?? (() => Response.json({ active: false }, { status: 404 }));
  const env = {
    PLATFORM_SECRET: secret,
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({ first: async () => sql.includes("FROM spaces") ? { id: spaceId } : null }) }) },
    SPACES_WORKER: { fetch: async () => Response.json({ data: [] }) },
    TASK_DO: { idFromName: (name: string) => name, get: () => ({ fetch: (input: string | Request, init?: RequestInit) => taskDo.fetch(typeof input === "string" ? new Request(input, init) : input) }) },
    NAELAO_AGENT_DO: { idFromName: (name: string) => name, get: (name: string) => ({ fetch: async (input: string | Request, init?: RequestInit) => {
      const request = typeof input === "string" ? new Request(input, init) : input;
      const path = new URL(request.url).pathname;
      agentCalls.push({ name, call: `${request.method} ${path}` });
      return agent(name, request);
    } }) },
  } as never;
  return { env, agentCalls, call };
}

async function request(path: string, env: never, method: "GET" | "POST" = "GET") {
  return app.request(path, { method, headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-user-id": userId,
    "x-naelao-role": "owner", "x-naelao-internal-token": await mintInternalToken(secret, tenantId) } }, env);
}

const base = `/spaces/${spaceId}/sessions/${sessionId}/agent`;
const runningRun: AgentReply = (_n, r) => new URL(r.url).pathname === "/runs/task-1" ? Response.json({ id: "task-1", status: "running", partial_answer: "hi" }) : Response.json({ active: false });

describe("AgentTaskWorkflow request correlation", () => {
  it("retains a valid caller request ID on the internal task dispatch", () => {
    expect(agentTaskDispatchHeaders({ tenantId, requestId: "qa-owner-chat-correlation-1" }, "signed-token"))
      .toEqual({ "Content-Type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": "signed-token", "x-request-id": "qa-owner-chat-correlation-1" });
  });

  it("does not forward malformed request IDs", () => {
    expect(agentTaskDispatchHeaders({ tenantId, requestId: "bad\nheader" }, "signed-token"))
      .toEqual({ "Content-Type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": "signed-token" });
  });
});

describe("durable run routes use the task's recorded Agent DO key (R12)", () => {
  it("status polls the composite Agent DO for a task that recorded one, and the bare session DO otherwise", async () => {
    const keyed = await harness({ agentDoKey: `${sessionId}:agent-x`, agent: runningRun });
    expect(await (await request(`${base}/runs/task-1`, keyed.env)).json()).toMatchObject({ status: "running", partial_answer: "hi" });
    const plain = await harness({ agent: runningRun });
    await request(`${base}/runs/task-1`, plain.env);
    expect(keyed.agentCalls[0]!.name).not.toBe(plain.agentCalls[0]!.name);
  });

  it("ignores a key recorded for another session or tenant", async () => {
    const plain = await harness({ agent: runningRun });
    await request(`${base}/runs/task-1`, plain.env);
    const foreignKey = await harness({ agentDoKey: "other-thread:agent-x", agent: runningRun });
    await request(`${base}/runs/task-1`, foreignKey.env);
    expect(foreignKey.agentCalls[0]!.name).toBe(plain.agentCalls[0]!.name);
    const foreignTenant = await harness({ tenant: "tenant-b", agentDoKey: `${sessionId}:agent-x`, agent: runningRun });
    await request(`${base}/runs/task-1`, foreignTenant.env);
    expect(foreignTenant.agentCalls[0]!.name).toBe(plain.agentCalls[0]!.name);
  });

  it("cancel goes to the recorded Agent DO", async () => {
    const keyed = await harness({ agentDoKey: `${sessionId}:agent-x` });
    await keyed.call("/tasks/task-1/status", "PUT", { status: "processing" });
    const cancelling: AgentReply = () => Response.json({ id: "task-1", status: "cancelling" });
    const f = await harness({ agentDoKey: `${sessionId}:agent-x`, agent: cancelling });
    await f.call("/tasks/task-1/status", "PUT", { status: "processing" });
    const response = await request(`${base}/runs/task-1/cancel`, f.env, "POST");
    expect(await response.json()).toMatchObject({ status: "cancelling" });
    const plain = await harness({ agent: cancelling });
    await plain.call("/tasks/task-1/status", "PUT", { status: "processing" });
    await request(`${base}/runs/task-1/cancel`, plain.env, "POST");
    expect(f.agentCalls[0]!.name).not.toBe(plain.agentCalls[0]!.name);
  });

  it("does not expose the routing key through the client task routes", async () => {
    const f = await harness({ agentDoKey: `${sessionId}:agent-x` });
    const body = JSON.stringify(await (await request(`/spaces/${spaceId}/tasks/task-1`, f.env)).json());
    expect(body).not.toContain("agent-x");
  });
});

describe("cancel of a queued durable run (R3)", () => {
  it("records a stop request and returns a queued receipt instead of 404", async () => {
    const f = await harness();
    const response = await request(`${base}/runs/task-1/cancel`, f.env, "POST");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "task-1", status: "cancel_requested", phase: "queued" });
    expect(f.agentCalls).toEqual([]);
    expect(await (await f.call("/tasks/task-1")).json()).toMatchObject({ status: "queued", stop_requested: true });
  });

  it("records the stop when a processing task has no Agent DO run yet", async () => {
    const f = await harness();
    await f.call("/tasks/task-1/status", "PUT", { status: "processing" });
    const response = await request(`${base}/runs/task-1/cancel`, f.env, "POST");
    expect(await response.json()).toEqual({ id: "task-1", status: "cancel_requested", phase: "dispatching" });
    expect(f.agentCalls.length).toBeGreaterThan(0);
  });

  it("distinguishes an already-terminal task", async () => {
    const f = await harness();
    await f.call("/tasks/task-1/status", "PUT", { status: "processing" });
    await f.call("/tasks/task-1/status", "PUT", { status: "complete", result: "{}" });
    const response = await request(`${base}/runs/task-1/cancel`, f.env, "POST");
    expect(await response.json()).toMatchObject({ status: "already_terminal", phase: "terminal", task_status: "complete" });
    expect(f.agentCalls).toEqual([]);
  });

  it("still returns the Agent DO 404 for an id that is not a task of this conversation", async () => {
    const f = await harness({ session: "someone-elses-thread" });
    const response = await request(`${base}/runs/task-1/cancel`, f.env, "POST");
    expect(response.status).toBe(404);
  });
});

describe("run status and active-run include TaskDO state (R4)", () => {
  it("returns the terminal TaskDO result when the Agent DO still says running", async () => {
    const f = await harness({ agent: runningRun });
    await f.call("/tasks/task-1/status", "PUT", { status: "processing" });
    await f.call("/tasks/task-1/status", "PUT", { status: "complete", result: JSON.stringify({ final_answer: "done" }) });
    expect(await (await request(`${base}/runs/task-1`, f.env)).json()).toMatchObject({ id: "task-1", status: "completed", final_answer: "done" });
  });

  it("reports a queued or dispatching task as the active run when the Agent DO has none", async () => {
    const f = await harness();
    expect(await (await request(`${base}/active-run`, f.env)).json()).toEqual({ active: true, run_id: "task-1", status: "queued", source: "task" });
    await f.call("/tasks/task-1/status", "PUT", { status: "processing" });
    expect(await (await request(`${base}/active-run`, f.env)).json()).toMatchObject({ active: true, run_id: "task-1", status: "dispatching" });
    await f.call("/tasks/task-1/status", "PUT", { status: "complete", result: "{}" });
    expect(await (await request(`${base}/active-run`, f.env)).json()).toEqual({ active: false, latest_run_id: "task-1" });
  });

  it("returns the newest failed task ID for read-only status hydration", async () => {
    const f = await harness();
    await f.call("/tasks/task-1/status", "PUT", { status: "processing" });
    await f.call("/tasks/task-1/status", "PUT", { status: "failed", result: JSON.stringify({ error: "group authority unavailable" }) });
    expect(await (await request(`${base}/active-run`, f.env)).json()).toEqual({ active: false, latest_run_id: "task-1" });
  });

  it("prefers the Agent DO's live run, found through the recorded key", async () => {
    const f = await harness({ agentDoKey: `${sessionId}:agent-x`, agent: () => Response.json({ active: true, run_id: "task-1", status: "running", live_steps: [] }) });
    expect(await (await request(`${base}/active-run`, f.env)).json()).toMatchObject({ active: true, status: "running", live_steps: [] });
  });
});

describe("AgentTaskWorkflow honours a recorded stop (R3)", () => {
  it("finishes the task as cancelled without dispatching to the agent", async () => {
    const f = await harness();
    await f.call("/tasks/task-1/stop-request", "POST", { requested_by: userId });
    const dispatched: string[] = [];
    const env = {
      PLATFORM_SECRET: secret,
      TASK_DO: { idFromName: (name: string) => name, get: () => ({ fetch: (input: string | Request, init?: RequestInit) => (f.env as { TASK_DO: { get: () => { fetch: (i: unknown, n?: unknown) => Promise<Response> } } }).TASK_DO.get().fetch(input, init) }) },
      AGENTS_WORKER: { fetch: async (url: string) => { dispatched.push(url); return Response.json({}); } },
    };
    const workflow = new AgentTaskWorkflow({} as never, env as never);
    const step = { do: async (_name: string, a: unknown, b?: unknown) => (typeof a === "function" ? a : b as () => Promise<unknown>)() };
    const outcome = await (workflow as unknown as { runSteps: (e: unknown, s: unknown) => Promise<string> }).runSteps(
      { instanceId: "task-1", timestamp: new Date(), payload: { taskId: "task-1", spaceId, sessionId, tenantId, goal: "x", model: "m", taskDoName: `tasks:${spaceId}` } }, step);
    expect(outcome).toBe("failed");
    expect(dispatched).toEqual([]);
    expect(await (await f.call("/tasks/task-1")).json()).toMatchObject({ status: "failed", error: "Run cancelled before it started", result: { error_code: "run_cancelled" } });
  });
});

describe("a temporary chat on the long-running path", () => {
  it("tells the agent run to leave memory alone", async () => {
    const f = await harness();
    const bodies: string[] = [];
    const journal = { claimAgentRun: async () => true, fetch: async () => Response.json({ claimed: true }) };
    const env = { PLATFORM_SECRET: secret, TASK_DO: (f.env as { TASK_DO: unknown }).TASK_DO,
      WORKFLOW_RUN_DO: { idFromName: (name: string) => name, get: () => journal },
      AGENTS_WORKER: { fetch: async (input: string | Request, init?: RequestInit) => {
        bodies.push(await (typeof input === "string" ? new Request(input, init) : input).clone().text());
        return Response.json({ id: "task-1", status: "completed", final_answer: "ok" });
      } } };
    const workflow = new AgentTaskWorkflow({} as never, env as never);
    const step = { do: async (_name: string, a: unknown, b?: unknown) => (typeof a === "function" ? a : b as () => Promise<unknown>)() };
    await (workflow as unknown as { runSteps: (e: unknown, s: unknown) => Promise<string> }).runSteps(
      { instanceId: "task-1", timestamp: new Date(), payload: { taskId: "task-1", spaceId, sessionId, tenantId, goal: "x", model: "m", taskDoName: `tasks:${spaceId}`, memoryOff: true } }, step)
      .catch(() => undefined);
    expect(bodies.some(body => body.includes('"memoryOff":true'))).toBe(true);
  });
});

describe("a voice task on the long-running path", () => {
  it("tells the agent run that the voice model wrote the task", async () => {
    const f = await harness();
    const bodies: string[] = [];
    const journal = { claimAgentRun: async () => true, fetch: async () => Response.json({ claimed: true }) };
    const env = { PLATFORM_SECRET: secret, TASK_DO: (f.env as { TASK_DO: unknown }).TASK_DO,
      WORKFLOW_RUN_DO: { idFromName: (name: string) => name, get: () => journal },
      AGENTS_WORKER: { fetch: async (input: string | Request, init?: RequestInit) => {
        bodies.push(await (typeof input === "string" ? new Request(input, init) : input).clone().text());
        return Response.json({ id: "task-1", status: "completed", final_answer: "ok" });
      } } };
    const workflow = new AgentTaskWorkflow({} as never, env as never);
    const step = { do: async (_name: string, a: unknown, b?: unknown) => (typeof a === "function" ? a : b as () => Promise<unknown>)() };
    await (workflow as unknown as { runSteps: (e: unknown, s: unknown) => Promise<string> }).runSteps(
      { instanceId: "task-1", timestamp: new Date(), payload: { taskId: "task-1", spaceId, sessionId, tenantId, goal: "x", model: "m", taskDoName: `tasks:${spaceId}`, voiceBrief: true } }, step)
      .catch(() => undefined);
    expect(bodies.some(body => body.includes('"voiceBrief":true'))).toBe(true);
  });
});

// Staging, 2026-12-20: an approval's continuation runs under a fresh run id on the DO that
// suspended the run, and the task it continues is already terminal. The chat was told "run not
// found" while it kept running, and the next message started a second run instead of queueing.
describe("an approval continuation on a terminal task's Agent DO", () => {
  const key = `${sessionId}:agent-x`;
  const continuation: AgentReply = async (name, r) => {
    const path = new URL(r.url).pathname;
    if (name !== await getDOName("agent", key, tenantId, secret)) return Response.json({ active: false }, { status: 404 });
    if (path === "/runs/resume-1") return Response.json({ id: "resume-1", status: "running" });
    if (path === "/active-run") return Response.json({ active: true, run_id: "resume-1", status: "running" });
    return Response.json({}, { status: 404 });
  };

  it("status finds the continuation on the DO the conversation's task ran on", async () => {
    const f = await harness({ agentDoKey: key, agent: continuation });
    await f.call("/tasks/task-1/status", "PUT", { status: "processing" });
    await f.call("/tasks/task-1/status", "PUT", { status: "complete", result: JSON.stringify({ final_answer: "waiting for approval" }) });
    const response = await request(`${base}/runs/resume-1`, f.env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: "resume-1", status: "running" });
  });

  it("active-run reports the continuation so a new message queues behind it", async () => {
    const f = await harness({ agentDoKey: key, agent: continuation });
    await f.call("/tasks/task-1/status", "PUT", { status: "processing" });
    await f.call("/tasks/task-1/status", "PUT", { status: "complete", result: "{}" });
    expect(await (await request(`${base}/active-run`, f.env)).json()).toMatchObject({ active: true, run_id: "resume-1" });
  });

  it("still answers not found for a run that is nowhere", async () => {
    const f = await harness({ agentDoKey: key, agent: continuation });
    await f.call("/tasks/task-1/status", "PUT", { status: "processing" });
    await f.call("/tasks/task-1/status", "PUT", { status: "complete", result: "{}" });
    expect((await request(`${base}/runs/missing-run`, f.env)).status).toBe(404);
  });
});
