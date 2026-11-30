import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { requestId } from "./middleware.js";

describe("requestId middleware failure visibility (NQA07)", () => {
  it("adds request_id to inline JSON 5xx bodies, logs them, and leaves 4xx bodies exact", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = new Hono();
    app.use("*", requestId);
    app.get("/boom", (c) => c.json({ error_code: "upstream_failed" }, 502));
    app.get("/bad", (c) => c.json({ error_code: "bad" }, 400));
    const boom = await app.request("/boom", { headers: { "x-request-id": "rid-1" } });
    expect(await boom.json()).toEqual({ error_code: "upstream_failed", request_id: "rid-1" });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: "http_5xx", request_id: "rid-1", status: 502 }));
    const bad = await app.request("/bad", { headers: { "x-request-id": "rid-2" } });
    expect(await bad.json()).toEqual({ error_code: "bad" });
    expect(bad.headers.get("x-request-id")).toBe("rid-2");
    log.mockRestore();
  });
});
