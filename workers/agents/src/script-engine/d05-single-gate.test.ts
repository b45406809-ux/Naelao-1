import { describe, expect, it, vi } from "vitest";
import type { FastDecisionGateway } from "@naelao/agent-sdk";
import { gateStructuredFacts } from "./project-memory-client.js";
import type { MemoryRecallResult } from "./types.js";

// D05.8.4: one sentry decision batch per recall. Store, composite and prebuilt layers all gated the
// same candidates before this, so a single recall cost three rounds of model scoring.
function fact(id: string, text: string): MemoryRecallResult {
  return { id, layer: "structured_fact", text, score: 1, role_rank: 1 };
}

describe("single gate per recall", () => {
  const candidates = [fact("f1", "refund window 30 days"), fact("f2", "shipping window 5 days")];

  it("does not re-score rows that an earlier gate already admitted", async () => {
    const score = vi.fn(async () => ({ value: 9, confidence: 0.99 }));
    const fastDecision = { score } as unknown as FastDecisionGateway;
    const first = await gateStructuredFacts("refund window", candidates, fastDecision);
    expect(score).toHaveBeenCalledTimes(2);
    expect(first.every((row) => row.gated === true)).toBe(true);

    const second = await gateStructuredFacts("refund window", first, fastDecision);
    expect(score).toHaveBeenCalledTimes(2);
    expect(second.map((row) => row.id)).toEqual(first.map((row) => row.id));
  });

  it("gates rows once even when the sentry is unavailable", async () => {
    const score = vi.fn(async () => { throw new Error("sentry down"); });
    const fastDecision = { score } as unknown as FastDecisionGateway;
    const first = await gateStructuredFacts("refund window", candidates, fastDecision);
    const second = await gateStructuredFacts("refund window", first, fastDecision);
    expect(score.mock.calls.length).toBe(2);
    expect(second.length).toBe(first.length);
  });
});
