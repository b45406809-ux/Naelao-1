import { describe, expect, it } from "vitest";
import { blueprintSeedFacts } from "./blueprint-seed-facts.js";

describe("template starting facts", () => {
  it("keeps complete facts, at most fifty, and removes secrets", () => {
    const fact = (n: number) => ({ entity: "shop", relation: `rule ${n}`, attribute: "open at nine" });
    expect(blueprintSeedFacts({ seedFacts: Array.from({ length: 60 }, (_, n) => fact(n)) })).toHaveLength(50);
    expect(blueprintSeedFacts({ seedFacts: [{ entity: "shop", relation: "", attribute: "x" }, null as never] })).toEqual([]);
    expect(blueprintSeedFacts({})).toEqual([]);
    const [scrubbed] = blueprintSeedFacts({ seedFacts: [{ entity: "card", relation: "number", attribute: "4111 1111 1111 1111" }] });
    expect(scrubbed!.attribute).not.toContain("4111");
  });
});
