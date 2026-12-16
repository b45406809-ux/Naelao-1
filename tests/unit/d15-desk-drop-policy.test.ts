import { describe, expect, it } from "vitest";
import {
  createChallengeRateLimiter,
  createOwnerConfirmations,
  readBoundedChallengeBody,
} from "../../workers/spaces/src/desk-drop-policy.js";

// D15-04 (master spec D15.M5.1 and D15.M5.2, lines ~5829-5840; ordered item 4 at ~5912).
// Pure policy for the Desk Drop server side: bounded challenge body, rate limit per IP, and the
// phone YES confirmation that must happen before a ticket is issued. The route that calls these
// helpers is workers/spaces/src/routes/desk-drop.ts, which is outside this lane's paths.

describe("Desk Drop challenge body bound (D15.M5.1)", () => {
  it("rejects a 1 MB body with 413", () => {
    const body = JSON.stringify({ productId: "p", padding: "x".repeat(1024 * 1024) });
    expect(readBoundedChallengeBody(body)).toEqual({ ok: false, status: 413, error_code: "payload_too_large" });
  });

  it("accepts the small challenge body and parses it", () => {
    expect(readBoundedChallengeBody(JSON.stringify({ productId: "naelao-desk" }))).toEqual({ ok: true, value: { productId: "naelao-desk" } });
  });

  it("rejects malformed JSON with 400 and does not throw", () => {
    expect(readBoundedChallengeBody("{not json")).toEqual({ ok: false, status: 400, error_code: "bad_request" });
  });

  it("counts UTF-8 bytes, not characters", () => {
    // 600 KB of three-byte characters is 1.8 MB on the wire, so it must be refused.
    const body = JSON.stringify({ productId: "p", text: "€".repeat(600 * 1024) });
    expect(readBoundedChallengeBody(body).ok).toBe(false);
  });
});

describe("Desk Drop challenge rate limit (D15.M5.1)", () => {
  it("allows 10 requests per minute per IP and returns 429 on the 11th", () => {
    const limiter = createChallengeRateLimiter({ limit: 10, windowMs: 60_000 });
    const now = 1_000_000;
    for (let i = 0; i < 10; i += 1) expect(limiter.hit("203.0.113.7", now + i).allowed).toBe(true);
    const eleventh = limiter.hit("203.0.113.7", now + 10);
    expect(eleventh.allowed).toBe(false);
    expect(eleventh.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("keeps a separate budget per IP", () => {
    const limiter = createChallengeRateLimiter({ limit: 10, windowMs: 60_000 });
    for (let i = 0; i < 10; i += 1) limiter.hit("198.51.100.1", 0);
    expect(limiter.hit("198.51.100.2", 0).allowed).toBe(true);
  });

  it("resets once the window has passed", () => {
    const limiter = createChallengeRateLimiter({ limit: 10, windowMs: 60_000 });
    for (let i = 0; i < 10; i += 1) limiter.hit("203.0.113.9", 0);
    expect(limiter.hit("203.0.113.9", 0).allowed).toBe(false);
    expect(limiter.hit("203.0.113.9", 60_001).allowed).toBe(true);
  });
});

describe("Desk Drop phone confirmation (D15.M5.2, anti-phishing)", () => {
  const device = { coarseLocation: "Lisbon, PT", device: "Chrome on Windows" };

  it("never issues a ticket for an attacker challenge the owner answers NO to", () => {
    const confirmations = createOwnerConfirmations({ ttlMs: 90_000 });
    confirmations.request("challenge-attacker", device, 0);
    expect(confirmations.reply("challenge-attacker", "NO", 1_000)).toBe("denied");
    expect(confirmations.ticketAllowed("challenge-attacker", 2_000)).toBe(false);
  });

  it("issues a ticket only after YES, and a later NO cannot revoke it", () => {
    const confirmations = createOwnerConfirmations({ ttlMs: 90_000 });
    confirmations.request("challenge-owner", device, 0);
    expect(confirmations.ticketAllowed("challenge-owner", 1_000)).toBe(false);
    expect(confirmations.reply("challenge-owner", "yes", 1_000)).toBe("confirmed");
    expect(confirmations.ticketAllowed("challenge-owner", 2_000)).toBe(true);
    expect(confirmations.reply("challenge-owner", "NO", 3_000)).toBe("already_answered");
    expect(confirmations.ticketAllowed("challenge-owner", 3_000)).toBe(true);
  });

  it("ignores replies that are neither YES nor NO and keeps waiting", () => {
    const confirmations = createOwnerConfirmations({ ttlMs: 90_000 });
    confirmations.request("challenge-wait", device, 0);
    expect(confirmations.reply("challenge-wait", "maybe", 1_000)).toBe("awaiting");
    expect(confirmations.ticketAllowed("challenge-wait", 1_000)).toBe(false);
  });

  it("expires after the challenge window and rejects a late YES", () => {
    const confirmations = createOwnerConfirmations({ ttlMs: 90_000 });
    confirmations.request("challenge-late", device, 0);
    expect(confirmations.reply("challenge-late", "YES", 90_001)).toBe("expired");
    expect(confirmations.ticketAllowed("challenge-late", 90_001)).toBe(false);
  });

  it("reports an unknown challenge rather than confirming it", () => {
    const confirmations = createOwnerConfirmations({ ttlMs: 90_000 });
    expect(confirmations.reply("never-requested", "YES", 0)).toBe("unknown");
    expect(confirmations.ticketAllowed("never-requested", 0)).toBe(false);
  });

  it("exposes the device summary the owner sees on the phone", () => {
    const confirmations = createOwnerConfirmations({ ttlMs: 90_000 });
    const prompt = confirmations.request("challenge-prompt", device, 0);
    expect(prompt.question).toContain("Reply YES");
    expect(prompt.question).toContain("Lisbon, PT");
    expect(prompt.question).toContain("Chrome on Windows");
  });
});
