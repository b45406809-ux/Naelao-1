import { BUILT_IN_SPACE_TEMPLATES, instantiateBlueprint } from "@naelao/agent-sdk";
import { evaluateBlueprintSecurity } from "@naelao/security";
import { describe, expect, it } from "vitest";
import { builtInListings } from "../../marketplace/src/built-in-templates.js";
import { builtInTemplate, loadCertifiedBlueprint, trustedBlueprintSource } from "./certified-blueprint.js";

const on = { REFERENCE_TEMPLATES_ENABLED: "true", PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } as never };

describe("templates that ship with Naelao", () => {
  it("are listed exactly as they are installed", () => {
    expect(builtInListings("", undefined).map((row) => [row.id, row.name, row.description, row.category]))
      .toEqual(BUILT_IN_SPACE_TEMPLATES.map((item) => [item.id, item.metadata.name, item.metadata.description, item.templateCategory]));
    expect(builtInListings("repository", undefined).map((row) => row.name)).toEqual(["Software Development"]);
  });

  it("load and are trusted only where switched on", async () => {
    for (const template of BUILT_IN_SPACE_TEMPLATES) {
      expect(() => instantiateBlueprint(template, "space-1")).not.toThrow();
      expect(evaluateBlueprintSecurity(template).publishable).toBe(true);
      const value = await loadCertifiedBlueprint(on, "tenant", template.id);
      expect(value?.builtIn).toBe(true);
      expect(await trustedBlueprintSource(value!, value!.blueprint, "secret")).toBe(true);
      expect(await loadCertifiedBlueprint({ ...on, REFERENCE_TEMPLATES_ENABLED: "false" }, "tenant", template.id)).toBeNull();
      expect(builtInTemplate({}, template.id)).toBeUndefined();
    }
  });
});
