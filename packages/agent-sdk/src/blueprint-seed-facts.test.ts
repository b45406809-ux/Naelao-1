import { describe, expect, it } from "vitest";
import { attachBlueprintSeedFacts, blueprintSeedFacts } from "./blueprint-seed-facts.js";

describe("template starting facts", () => {
  it("keeps complete facts, at most fifty, and removes secrets", () => {
    const fact = (n: number) => ({ entity: "shop", relation: `rule ${n}`, attribute: "open at nine" });
    expect(blueprintSeedFacts({ seedFacts: Array.from({ length: 60 }, (_, n) => fact(n)) })).toHaveLength(50);
    expect(blueprintSeedFacts({ seedFacts: [{ entity: "shop", relation: "", attribute: "x" }, null as never] })).toEqual([]);
    expect(blueprintSeedFacts({})).toEqual([]);
    const [scrubbed] = blueprintSeedFacts({ seedFacts: [{ entity: "card", relation: "number", attribute: "4111 1111 1111 1111" }] });
    expect(scrubbed!.attribute).not.toContain("4111");
  });

  it("attaches an author's facts to the named Project, and refuses ones it would have to drop", () => {
    const blueprint = { projects: [{ id: "shop", name: "Shop" }] } as never;
    const facts = [{ entity: "shop", relation: "opens at", attribute: "nine" }];
    expect((attachBlueprintSeedFacts(blueprint, { shop: facts }) as { projects: Array<{ seedFacts?: unknown }> }).projects[0]!.seedFacts).toEqual(facts);
    expect(() => attachBlueprintSeedFacts(blueprint, { other: facts })).toThrow("blueprint_seed_facts_project_unknown");
    expect(() => attachBlueprintSeedFacts(blueprint, { shop: [{ entity: "shop", relation: "", attribute: "x" }] })).toThrow("blueprint_seed_facts_invalid");
    expect(() => attachBlueprintSeedFacts(blueprint, [])).toThrow("blueprint_seed_facts_invalid");
  });
});
