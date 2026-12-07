import { describe, expect, it } from "vitest";
import { retryDelayMs } from "./reasoner.js";

describe("reasoner provider retry policy", () => {
  it.each([500, 502, 504])("retries transient HTTP %i with bounded jittered backoff", (status) => {
    expect(retryDelayMs(status, new Headers(), "upstream error", 0, 0)).toBe(500);
    expect(retryDelayMs(status, new Headers(), "upstream error", 0, 1)).toBe(1_500);
    expect(retryDelayMs(status, new Headers(), "upstream error", 1, 0.5)).toBe(2_000);
  });

  it("honors provider Retry-After and declines permanent daily quota and nonretryable statuses", () => {
    expect(retryDelayMs(429, new Headers({ "retry-after": "2" }), "rate limited", 0)).toBe(2_500);
    expect(retryDelayMs(503, new Headers(), "daily quota exceeded", 0)).toBeUndefined();
    expect(retryDelayMs(401, new Headers({ "retry-after": "1" }), "unauthorized", 0)).toBeUndefined();
    expect(retryDelayMs(400, new Headers(), "bad request", 0)).toBeUndefined();
  });

  it("rejects provider delays above the whole retry-wait ceiling", () => {
    expect(retryDelayMs(429, new Headers({ "retry-after": "36" }), "rate limited", 0)).toBeUndefined();
  });
});
