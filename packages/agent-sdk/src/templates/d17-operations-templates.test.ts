import { describe, expect, it } from "vitest";
import { instantiateBlueprint } from "../blueprint.js";
import { COMMERCIAL_CLEANING_OPERATIONS_SPACE_TEMPLATE } from "./commercial-cleaning-space.js";
import { CORPORATE_RECOVERY_CLAIMS_DEMO_SPACE_TEMPLATE } from "./corporate-recovery-claims.js";

const templates = [COMMERCIAL_CLEANING_OPERATIONS_SPACE_TEMPLATE, CORPORATE_RECOVERY_CLAIMS_DEMO_SPACE_TEMPLATE];

describe("D17 operations reference templates (T1.a)", () => {
  it.each(templates)("describes $id as a schema 2.0 Space with no credentials and no kernel registration", (template) => {
    expect(template.schemaVersion).toBe("2.0");
    expect(template.requiredCredentials ?? []).toEqual([]);
    expect(template.projects.length).toBeGreaterThan(0);
    expect(new Set(template.projects.map((project) => project.id)).size).toBe(template.projects.length);
    for (const project of template.projects) {
      expect(["DualPane", "CanvasFirst", "HeadlessPipeline", "TerminalFirst"]).toContain(project.kind);
      expect(project.systemPrompt.length).toBeGreaterThan(80);
    }
    expect(JSON.stringify(template)).not.toMatch(/sk_live_|ghp_|whsec_/);
  });

  it.each(templates)("instantiates $id for an independent private Space without leaking overrides", (template) => {
    const one = instantiateBlueprint(template, "space-one");
    const two = instantiateBlueprint(template, "space-two");
    expect(one.metadata.targetSpaceId).toBe("space-one");
    expect(two.metadata.targetSpaceId).toBe("space-two");
    one.projects[0]!.systemPrompt = "local override";
    expect(two.projects[0]!.systemPrompt).not.toBe("local override");
    expect(template.projects[0]!.systemPrompt).not.toBe("local override");
  });

  it.each(templates)("does not grant connections to $id by default", (template) => {
    for (const project of template.projects) expect(project.capabilities ?? []).toEqual([]);
  });

  it("rejects a schema 1.x copy with a migration hint at instantiation time", () => {
    const legacy = { ...COMMERCIAL_CLEANING_OPERATIONS_SPACE_TEMPLATE, schemaVersion: "1.0" } as unknown as typeof COMMERCIAL_CLEANING_OPERATIONS_SPACE_TEMPLATE;
    expect(() => instantiateBlueprint(legacy, "space-legacy")).toThrow(/2\.0|schema|migrat/i);
  });
});
