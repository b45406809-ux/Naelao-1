import { describe, expect, it } from "vitest";
import {
  CREDITS_PER_USD, DEFAULT_MARGIN, RATE_CARD, RATE_CARD_VERSION, calculateResourceCredits, meterCredits, tokensToCredits,
  chargeMicrosFromProviderCost, chargeMicrosToCredits, providerCostMicrosFromUsd, walletCreditsForChargeMicros,
  type MeterKind,
} from "./index.js";

const KINDS = Object.keys(RATE_CARD) as MeterKind[];

describe("rate card", () => {
  it("prices provider cost in integer micro-USD and rounds wallet draws only after aggregation", () => {
    for (let index = 0; index <= 10_000; index++) {
      const cost = index / 1_000;
      expect(chargeMicrosFromProviderCost(cost)).toBe(Math.max(0, Math.ceil(cost * 1_000_000 * DEFAULT_MARGIN - 1e-9)));
    }
    const tinyReceipts = Array.from({ length: 10_000 }, () => chargeMicrosFromProviderCost(0.000001));
    const oneReceipt = chargeMicrosFromProviderCost(0.01);
    expect(Math.abs(tinyReceipts.reduce((sum, value) => sum + value, 0) - oneReceipt)).toBeLessThanOrEqual(tinyReceipts.length);
    expect(chargeMicrosToCredits(1)).toBe(0.0001);
    expect(walletCreditsForChargeMicros(20_001)).toBe(3);
  });
  it("rejects impossible provider prices and amounts", () => {
    for (const cost of [Number.NaN, Number.POSITIVE_INFINITY, -0.01, 1_000_000_000]) {
      expect(() => chargeMicrosFromProviderCost(cost)).toThrow(RangeError);
    }
    expect(() => chargeMicrosFromProviderCost(1, 0.9)).toThrow(RangeError);
    expect(() => chargeMicrosToCredits(-1)).toThrow(RangeError);
    expect(() => walletCreditsForChargeMicros(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
  });
  it("converts provider cost independently from the platform charge", () => {
    expect(providerCostMicrosFromUsd(0.005)).toBe(5_000);
    expect(chargeMicrosFromProviderCost(0.005)).toBe(5_750);
    expect(() => providerCostMicrosFromUsd(-1)).toThrow(RangeError);
    expect(() => providerCostMicrosFromUsd(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
  it("has a content hash version and the 1.15 default margin", async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(RATE_CARD)));
    const rateCardHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    expect(RATE_CARD_VERSION).toBe(`naelao-rate-${rateCardHash}`);
    expect(RATE_CARD_VERSION).toMatch(/^naelao-rate-[a-f0-9]{64}$/);
    expect(DEFAULT_MARGIN).toBe(1.15);
    expect(CREDITS_PER_USD).toBe(100);
  });
  it("covers every meter kind and returns integers", () => {
    expect(KINDS).toHaveLength(18);
    for (const kind of KINDS) {
      for (const q of [0, 1, 7, 1234.5]) {
        const credits = meterCredits(kind, q);
        expect(Number.isInteger(credits)).toBe(true);
        expect(credits).toBeGreaterThanOrEqual(0);
      }
      expect(meterCredits(kind, 0)).toBe(0);
    }
  });
  it("applies the margin and rounds up", () => {
    // 10 vCPU-hours * $0.072 * 1.15 * 100 = 82.8 -> 83
    expect(meterCredits("container_vcpu_hour", 10)).toBe(83);
    expect(meterCredits("llm_input_tokens", 1_000_000, { unitCostUsd: 0.000001 })).toBe(115);
    expect(meterCredits("llm_output_tokens", 1, { unitCostUsd: 0.000001 })).toBe(1);
  });
  it("rejects invalid quantities", () => {
    expect(() => meterCredits("sms", -1)).toThrow(RangeError);
    expect(() => meterCredits("sms", Number.NaN)).toThrow(RangeError);
  });
  it("marks unpriced meters", () => {
    expect(RATE_CARD.email_send.priced).toBe(false);
    expect(RATE_CARD.llm_input_tokens.priced).toBe(true);
  });
  it("keeps calculateResourceCredits identical to the legacy flat formulas", () => {
    for (const n of [1, 3, 9, 10, 11, 19, 20, 21, 99, 100, 101, 250, 1000, 4096, 12345, 0.5, 2.5]) {
      expect(calculateResourceCredits("isolate_run", n)).toBe(Math.ceil(n / 100));
      expect(calculateResourceCredits("workflow_step", n)).toBe(Math.ceil(n / 20));
      expect(calculateResourceCredits("browser_scrape", n)).toBe(Math.ceil(n / 10));
      expect(calculateResourceCredits("chromium_snapshot", n)).toBe(Math.ceil(n));
      expect(calculateResourceCredits("container_hour", n)).toBe(Math.ceil(n * 5));
      expect(calculateResourceCredits("voice_minute", n)).toBe(Math.ceil(n * 4));
    }
  });
  it("token conversion still uses the 1.15 margin", () => {
    expect(tokensToCredits(1_000_000, 0, "claude-sonnet-4-6")).toBe(Math.max(1, Math.ceil(3_000_000 * 1.15 * 100 / 1_000_000)));
  });
});
