import { describe, expect, it } from "vitest";
import { rateLimitTestIp } from "../plan/support/rate-limit-test-ip.mjs";

describe("local browser rate-limit test IPs", () => {
  it("assigns stable distinct benchmark addresses to valid per-test UUIDs", () => {
    const first = "ddc7c990-2064-4bb3-8b3d-126b6c6f6416";
    const second = "f042e194-6f13-4c05-bdd9-d9bd7a109078";
    expect(rateLimitTestIp(first)).toMatch(/^198\.(18|19)\.\d+\.\d+$/);
    expect(rateLimitTestIp(first)).toBe(rateLimitTestIp(first));
    expect(rateLimitTestIp(first)).not.toBe(rateLimitTestIp(second));
  });

  it("uses the fixed loopback fallback for an absent or malformed key", () => {
    expect(rateLimitTestIp(undefined)).toBe("127.0.0.1");
    expect(rateLimitTestIp("198.51.100.9")).toBe("127.0.0.1");
    expect(rateLimitTestIp("x".repeat(1000))).toBe("127.0.0.1");
  });
});
