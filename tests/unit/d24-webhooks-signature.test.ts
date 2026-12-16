import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signWebhookPayload, verifyWebhookSignature } from "@naelao/webhooks";

// D24.M7 webhooks: signature verification binds the timestamp, the payload and the secret, and
// rejects timestamps outside the tolerance window in both directions.

const NOW_MS = Date.UTC(2026, 11, 16, 12, 0, 0);
const SECRET = "webhook-secret-for-tests-0001";

describe("webhook signature verification (D24-05)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW_MS);
  });
  afterEach(() => vi.useRealTimers());

  it("accepts a fresh signature for the exact payload and secret", async () => {
    const ts = Math.floor(NOW_MS / 1000);
    const header = await signWebhookPayload("{\"event\":\"bot.created\"}", SECRET, ts);
    await expect(verifyWebhookSignature("{\"event\":\"bot.created\"}", header, SECRET)).resolves.toBe(true);
  });

  it("rejects a tampered payload, a wrong secret and a re-timestamped header", async () => {
    const ts = Math.floor(NOW_MS / 1000);
    const header = await signWebhookPayload("payload", SECRET, ts);
    await expect(verifyWebhookSignature("payload2", header, SECRET)).resolves.toBe(false);
    await expect(verifyWebhookSignature("payload", header, "other-secret-value-0002")).resolves.toBe(false);
    const moved = header.replace(`t=${ts}`, `t=${ts + 1}`);
    await expect(verifyWebhookSignature("payload", moved, SECRET)).resolves.toBe(false);
  });

  it("applies the default 300 second window in both directions", async () => {
    const now = Math.floor(NOW_MS / 1000);
    const old300 = await signWebhookPayload("p", SECRET, now - 300);
    const old301 = await signWebhookPayload("p", SECRET, now - 301);
    const future300 = await signWebhookPayload("p", SECRET, now + 300);
    const future301 = await signWebhookPayload("p", SECRET, now + 301);
    await expect(verifyWebhookSignature("p", old300, SECRET)).resolves.toBe(true);
    await expect(verifyWebhookSignature("p", old301, SECRET)).resolves.toBe(false);
    await expect(verifyWebhookSignature("p", future300, SECRET)).resolves.toBe(true);
    await expect(verifyWebhookSignature("p", future301, SECRET)).resolves.toBe(false);
  });

  it("honours a caller tolerance and rejects negative or non-finite tolerances", async () => {
    const now = Math.floor(NOW_MS / 1000);
    const old = await signWebhookPayload("p", SECRET, now - 3600);
    await expect(verifyWebhookSignature("p", old, SECRET, 3600)).resolves.toBe(true);
    await expect(verifyWebhookSignature("p", old, SECRET, -1)).resolves.toBe(false);
    await expect(verifyWebhookSignature("p", old, SECRET, Number.NaN)).resolves.toBe(false);
  });

  it("compares the expected and received digests without an early-exit equality check", () => {
    const source = readFileSync(new URL("../../packages/webhooks/src/index.ts", import.meta.url), "utf8");
    const verifyBody = source.slice(source.indexOf("export async function verifyWebhookSignature"), source.indexOf("// Enqueue a webhook delivery"));
    expect(verifyBody).toContain("diff |=");
    expect(verifyBody).not.toMatch(/expected\s*===|received\s*===|expectedSig\s*===/);
  });
});
