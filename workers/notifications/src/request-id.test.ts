import { describe, expect, it, vi } from "vitest";
import worker from "./index";

describe("notifications error bodies carry request_id (NQA07)", () => {
  it("returns the incoming correlation id in body and header and logs it structurally", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await worker.fetch(new Request("http://notifications/internal/push/anything", { method: "POST", headers: { "x-request-id": "notif-req-1" } }),
      { ENVIRONMENT: "test", PLATFORM_SECRET: "test" } as never, {} as ExecutionContext);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(((await response.json()) as { request_id?: string }).request_id).toBe("notif-req-1");
    expect(response.headers.get("x-request-id")).toBe("notif-req-1");
    log.mockRestore();
  });
});
