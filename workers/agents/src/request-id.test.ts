import { describe, expect, it, vi } from "vitest";
import { fetchAgentsRequest, withStubRequestId } from "./index";
import { handleChannelSessionQueue } from "./channels/session-queue";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./do/NaelaoAgentDO";

describe("agents request ids (NQA07)", () => {
  it("returns the incoming request id in the body and header of an error response", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await fetchAgentsRequest(new Request("http://agents/spaces/none/sessions/none/voice-ticket", {
      method: "POST", headers: { "x-request-id": "agents-req-1", "content-type": "application/json" }, body: "{}",
    }), { ENVIRONMENT: "test", PLATFORM_SECRET: "test" } as never, {} as ExecutionContext);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.headers.get("x-request-id")).toBe("agents-req-1");
    expect(((await response.json()) as { request_id?: string }).request_id).toBe("agents-req-1");
    log.mockRestore();
  });

  it("forwards the request id on Durable Object fetches", async () => {
    const seen: Array<string | null> = [];
    const stub = withStubRequestId({ fetch: async (r: Request) => { seen.push(r.headers.get("x-request-id")); return new Response("ok"); } }, "agents-req-2");
    await stub.fetch(new Request("http://do/x", { method: "POST", body: "{}" }) as never);
    expect(seen).toEqual(["agents-req-2"]);
  });

  it("logs the request id carried by a failing queue message", async () => {
    const logError = vi.fn();
    const retry = vi.fn();
    await handleChannelSessionQueue([{ id: "m1", ack: vi.fn(), retry, body: { type: "space_trigger", spaceId: "s", projectId: "p", tenantId: "t", message: "x", request_id: "q-req-3" } }], {
      process: async () => { throw new Error("boom"); }, logError,
    });
    expect(logError.mock.calls[0]![0]).toContain("request_id=q-req-3");
    expect(retry).toHaveBeenCalled();
  });

  it("logs request IDs for caught Durable Object errors without changing response bodies", async () => {
    const storage = createDOStorage();
    const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent-do-1" } } as never, {} as never);
    (agent as unknown as { ensureInit(): void }).ensureInit();
    (agent as unknown as { readRunTrace: () => never }).readRunTrace = () => { throw new Error("forced test error"); };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await agent.fetch(new Request("http://agent/runs/run-1/trace", {
      headers: { "x-request-id": "agent-do-req-1" },
    }));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error_code: "internal_error", message: "Error: forced test error" });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({
      event: "agent_do_error", request_id: "agent-do-req-1", error: "Error: forced test error",
    }));
    log.mockRestore();
  });
});
