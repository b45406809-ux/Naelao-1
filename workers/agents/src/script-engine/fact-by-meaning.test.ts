import { describe, expect, it } from "vitest";
import type { FastDecisionGateway } from "@naelao/agent-sdk";
import { factsToOffer, pickFactByMeaning } from "./project-memory-client.js";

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

describe("D05.8.9 which facts the pick is offered", () => {
  const fact = (entity: string, attribute: string) => ({ entity, relation: "is", attribute });
  const notes = Array.from({ length: 300 }, (_, i) => fact(`order ${i}`, "for the shop"));

  it("offers an old fact that shares a word with the question, ahead of hundreds of newer ones", () => {
    const offered = factsToOffer("where do we buy flour for the shop", [...notes, fact("supplier for flour", "Moinho Alto")], 200);
    expect(offered).toHaveLength(200);
    expect(offered[0]!.entity).toBe("supplier for flour");
    // The rest is the newest, in order.
    expect(offered[1]!.entity).toBe("order 0");
  });

  it("keeps everything when it all fits", () => {
    const few = notes.slice(0, 5);
    expect(factsToOffer("flour?", few)).toBe(few);
  });
});

describe("D05.8.9 more facts than one call takes", () => {
  const many = Array.from({ length: 1_300 }, (_, i) => ({ id: `${i}`, layer: "structured_fact" as const, text: `note ${i}`, score: 1 }));

  it("asks in batches of 200, five at most, and keeps the surest pick", async () => {
    const sizes: number[] = [];
    const gateway = { choice: async ({ criteria }: { criteria: Record<string, string> }) => {
      sizes.push(Object.keys(criteria).length - 1);
      if (criteria["f0"] === "note 200") return { value: "f0", confidence: 0.6 };
      if (criteria["f0"] === "note 600") return { value: "f1", confidence: 0.9 };
      return { value: "none", confidence: 0.99 };
    } } as unknown as FastDecisionGateway;
    expect((await pickFactByMeaning("who is it?", many, gateway)).map((f) => f.id)).toEqual(["601"]);
    expect(sizes).toEqual([200, 200, 200, 200, 200]);
  });
});
