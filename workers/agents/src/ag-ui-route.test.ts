import { describe, expect, it, vi } from "vitest";
import worker from "./index.js";
import { mintInternalToken } from "@naelao/http";

const secret = "ag-ui-route-test-secret";
const tenantId = "tenant-a";

async function postAgUi(body: unknown, scope: Record<string, unknown> = { project_id: null, private_scratchpad: true }) {
  const calls: Array<{ path: string; method: string; body: string }> = [];
  const fetch = vi.fn(async (request: Request) => {
    const url = new URL(request.url);
    calls.push({ path: url.pathname, method: request.method, body: request.method === "POST" ? await request.text() : "" });
    if (url.pathname.endsWith("/messages")) return Response.json({ id: "m1" }, { status: 201 });
    return Response.json(scope);
  });
  const response = await worker.fetch(new Request("https://agents.test/spaces/space-a/sessions/session-b/agent/ag-ui", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-naelao-tenant-id": tenantId,
      "x-naelao-user-id": "owner-a",
      "x-naelao-role": "owner",
      "x-naelao-internal-token": await mintInternalToken(secret, tenantId),
    },
    body: JSON.stringify(body),
  }), {
    PLATFORM_SECRET: secret,
    PLATFORM_DB: { prepare() { return { bind() { return { first: async () => ({ id: "space-a" }) }; } }; } },
    SPACES_WORKER: { fetch },
  } as never, { waitUntil() {}, passThroughOnException() {} } as never);
  return { response, calls };
}

describe("AG-UI RunAgentInput endpoint", () => {
  it("refuses input without a user message", async () => {
    const { response } = await postAgUi({ threadId: "session-b", runId: "r", messages: [{ id: "a", role: "assistant", content: "hi" }] });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error_code: "ag_ui_no_user_message" });
  });

  it("refuses a thread that is not this session", async () => {
    const { response } = await postAgUi({ threadId: "other", messages: [{ role: "user", content: "hi" }] });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error_code: "ag_ui_thread_mismatch" });
  });

  it("saves the message, runs it through /agent/run, and reports a refusal as AG-UI events", async () => {
    const { response, calls } = await postAgUi({ threadId: "session-b", runId: "r1", messages: [{ id: "msg-1", role: "user", content: [{ type: "text", text: "Show sales" }] }] });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const events = (await response.text()).trim().split("\n\n").map((frame) => JSON.parse(frame.replace(/^data: /, "")));
    expect(events.map((e) => e.type)).toEqual(["RUN_STARTED", "RUN_ERROR"]);
    expect(events[1]).toMatchObject({ code: "private_scratchpad_client_only" });
    const saved = calls.find((call) => call.path.endsWith("/messages"));
    expect(JSON.parse(saved!.body)).toEqual({ role: "user", content: "Show sales", client_message_id: "msg-1" });
    expect(calls.some((call) => call.path.endsWith("/compact-scope"))).toBe(true);
  });
});

describe("app tool results", () => {
  async function postResult(body: unknown, row: Record<string, unknown>, userId = "owner-a") {
    const hitlCalls: Array<{ path: string; method: string; body: string }> = [];
    const hitl = { fetch: vi.fn(async (input: string | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.url);
      hitlCalls.push({ path: url.pathname, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : "" });
      if (url.pathname.endsWith("/answer")) return Response.json({ id: "call-1", status: "answered" });
      return Response.json(row);
    }) };
    const response = await worker.fetch(new Request("https://agents.test/spaces/space-a/sessions/session-b/agent/app-tools/results", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": tenantId,
        "x-naelao-user-id": userId,
        "x-naelao-role": "owner",
        "x-naelao-internal-token": await mintInternalToken(secret, tenantId),
      },
      body: JSON.stringify(body),
    }), {
      PLATFORM_SECRET: secret,
      PLATFORM_DB: { prepare() { return { bind() { return { first: async () => ({ id: "space-a" }) }; } }; } },
      HITL_APPROVAL_DO: { idFromName: () => "hitl-id", get: () => hitl },
    } as never, { waitUntil() {}, passThroughOnException() {} } as never);
    return { response, hitlCalls };
  }
  const row = { kind: "app_tool", status: "pending", session_id: "session-b", tool_input: JSON.stringify({ user_id: "owner-a", name: "addTodo" }), resume_do_id: null };

  it("stores the result for the person whose run called the tool", async () => {
    const { response, hitlCalls } = await postResult({ call_id: "call-1", ok: true, output: { added: 1 } }, row);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ call_id: "call-1", accepted: true });
    const answer = hitlCalls.find((call) => call.path.endsWith("/answer"));
    expect(JSON.parse(JSON.parse(answer!.body).answer)).toEqual({ ok: true, output: { added: 1 } });
  });

  it("hides calls that belong to someone else, another session or a plain question", async () => {
    for (const [r, user] of [[row, "someone-else"], [{ ...row, session_id: "other" }, "owner-a"], [{ ...row, kind: "question" }, "owner-a"]] as const) {
      const { response, hitlCalls } = await postResult({ call_id: "call-1", ok: true }, r, user);
      expect(response.status).toBe(404);
      expect(hitlCalls.some((call) => call.path.endsWith("/answer"))).toBe(false);
    }
  });

  it("refuses a malformed result and an already answered call", async () => {
    expect((await postResult({ call_id: "call-1", ok: "yes" }, row)).response.status).toBe(400);
    expect((await postResult({ call_id: "call-1", ok: true }, { ...row, status: "answered" })).response.status).toBe(409);
  });
});
