import { describe, expect, it, vi } from "vitest";
import worker from "./index";

describe("spaces error bodies carry request_id (NQA07)", () => {
  it("returns the incoming correlation id in body and header and logs it structurally", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await worker.fetch(new Request("http://spaces/spaces/s1", { headers: { "x-request-id": "spaces-req-1" } }),
      { ENVIRONMENT: "test", PLATFORM_SECRET: "test" } as never, {} as ExecutionContext);
    expect(response.status).toBe(500);
    const body = await response.json() as { request_id?: string };
    expect(body.request_id).toBe("spaces-req-1");
    expect(response.headers.get("x-request-id")).toBe("spaces-req-1");
    // @naelao/logger writes each record as one JSON line.
    const records = log.mock.calls.map(([line]) => typeof line === "string" ? JSON.parse(line) : line);
    expect(records).toContainEqual(expect.objectContaining({ event: "unhandled_error", request_id: "spaces-req-1", code: "internal_error" }));
    log.mockRestore();
  });

  it("returns the incoming id when the body is too large for the worker", async () => {
    const response = await worker.fetch(new Request("http://spaces/spaces", { method: "POST", headers: { "x-request-id": "big-req", "content-length": String(9 * 1024 * 1024) },
      body: new Uint8Array(9 * 1024 * 1024) }), { ENVIRONMENT: "test", PLATFORM_SECRET: "test" } as never, {} as ExecutionContext);
    expect(response.status).toBe(413);
    expect(((await response.json()) as { request_id: string }).request_id).toBe("big-req");
  });
});
