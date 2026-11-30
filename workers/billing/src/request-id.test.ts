import { describe, expect, it, vi } from "vitest";
import worker from "./index";

describe("error bodies carry request_id (NQA07)", () => {
  it("returns the incoming correlation id in body and header", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await (worker as unknown as { fetch: (r: Request, e: unknown, c: unknown) => Promise<Response> }).fetch(
      new Request("http://worker/internal/product-user-checkout", { method: "POST", headers: { "x-request-id": "req-nqa07", "content-type": "application/json" }, body: "{}" }),
      { ENVIRONMENT: "test", PLATFORM_SECRET: "test" }, {});
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.headers.get("x-request-id")).toBe("req-nqa07");
    expect(((await response.json()) as { request_id?: string }).request_id).toBe("req-nqa07");
    log.mockRestore();
  });
});
