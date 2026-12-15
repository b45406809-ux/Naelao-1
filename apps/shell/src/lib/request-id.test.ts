import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, readRequestId, requestJson } from "./request";
import { splitErrorRef, userFacingErrorMessage } from "./user-facing-errors";

afterEach(() => vi.unstubAllGlobals());

describe("request id on API failures (NQA07)", () => {
  it("prefers the body request_id and falls back to the x-request-id header", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error_code: "internal_error", message: "boom", request_id: "req-body" }, { status: 500, headers: { "x-request-id": "req-header" } })));
    const body: ApiError = await requestJson<unknown>("/x", { method: "POST" }).catch((e) => e as ApiError) as ApiError;
    expect(body).toBeInstanceOf(ApiError);
    expect(body.requestId).toBe("req-body");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 502, headers: { "x-request-id": "req-header" } })));
    const header: ApiError = await requestJson<unknown>("/x", { method: "POST" }).catch((e) => e as ApiError) as ApiError;
    expect(header.requestId).toBe("req-header");
    expect(readRequestId(new Response(null, { headers: { "x-request-id": "bad id!" } }))).toBeUndefined();
  });

  it("shows Ref: <id> in the user-facing message and splits it for display", () => {
    const message = userFacingErrorMessage(new ApiError("Something broke", 500, "internal_error", "req-123"));
    expect(message).toBe("Something broke (Ref: req-123)");
    expect(splitErrorRef(message)).toEqual({ text: "Something broke", ref: "req-123" });
    expect(userFacingErrorMessage(new ApiError("Plain", 400, undefined))).toBe("Plain");
    expect(userFacingErrorMessage(new ApiError("destructive_mutation_denied", 403, undefined, "r1"))).toBe("destructive_mutation_denied");
  });
});
