import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError, apiFetch, withErrorRef } from "../../apps/dashboard/src/lib/api";

afterEach(() => vi.unstubAllGlobals());

describe("dashboard api client request id (NQA07)", () => {
  it("throws an error carrying request_id from the body, else the header", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ message: "bad", request_id: "rid-1" }, { status: 500 })));
    const a = await apiFetch("/spaces").catch((e) => e as ApiRequestError);
    expect(a).toBeInstanceOf(ApiRequestError);
    expect(a.requestId).toBe("rid-1");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("x", { status: 503, headers: { "x-request-id": "rid-2" } })));
    const b = await apiFetch("/spaces").catch((e) => e as ApiRequestError);
    expect(b.requestId).toBe("rid-2");
    expect(withErrorRef(b)).toBe("API error 503 (Ref: rid-2)");
    expect(withErrorRef(new Error("plain"))).toBe("plain");
  });
});
