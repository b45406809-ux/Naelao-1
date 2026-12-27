import { describe, expect, it } from "vitest";
import type { FastDecisionGateway } from "@naelao/agent-sdk";
import { pickFactByMeaning } from "./project-memory-client.js";

const facts = ["supplier for flour is Moinho Alto", "shop closes on Mondays"].map((text, i) => ({ id: `${i}`, layer: "structured_fact" as const, text, score: 1 }));
const picking = (value: string, confidence: number, seen: unknown[] = []) => ({ choice: async (input: unknown) => { seen.push(input); return { value, confidence }; } }) as unknown as FastDecisionGateway;

describe("D05.8.9 a fact found by meaning", () => {
  it("returns only the picked fact, and nothing for none or a guess", async () => {
    expect((await pickFactByMeaning("where do we buy flour?", facts, picking("f0", 0.9))).map((f) => f.id)).toEqual(["0"]);
    expect(await pickFactByMeaning("where do we buy flour?", facts, picking("none", 0.9))).toEqual([]);
    expect(await pickFactByMeaning("where do we buy flour?", facts, picking("f0", 0.2))).toEqual([]);
  });

  it("makes no call for a message that asks nothing, and returns nothing when the call fails", async () => {
    const seen: unknown[] = [];
    expect(await pickFactByMeaning("thanks, looks good", facts, picking("f0", 1, seen))).toEqual([]);
    expect(seen).toEqual([]);
    const failing = { choice: async () => { throw new Error("system_one_timeout"); } } as unknown as FastDecisionGateway;
    expect(await pickFactByMeaning("who is our supplier?", facts, failing)).toEqual([]);
  });
});
