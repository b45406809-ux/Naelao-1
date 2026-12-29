import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { defaultModelForPlan, planModelCatalog } from "@naelao/billing-core";
import { PlanModelList, ShowMoreModelsDialog } from "./PlanModelPicker";
import { ModelSelector, modelLabel } from "./ModelSelector";
import { accessForCatalogModel, searchCatalogModels, type ModelCatalogResponse, type PublicCatalogModel } from "@/lib/model-catalog";

function catalogFor(plan: string): ModelCatalogResponse {
  return { plan_tier: plan, default_model: defaultModelForPlan(plan), plan_models: planModelCatalog(plan), plan_snapshot_date: "2026-11-30",
    extra_model_blend_cap_usd_per_1m: null, catalog_available: true, catalog_observed_at: "2026-11-30T00:00:00.000Z", catalog_stale: false, models: full };
}
const mk = (id: string, name: string, inP: number, outP: number, tools = true): PublicCatalogModel => ({ model: `openrouter/${id}`, id, name, contextLength: 128000, inUsdPer1M: inP, outUsdPer1M: outP, tools, inputModalities: ["text"], createdAt: 1 });
const full = [mk("z-ai/glm-5.3-flash", "Z.ai: GLM 5.3 Flash", 0.105, 0.34), mk("acme/cheap-x", "Acme Cheap X", 0.5, 1), mk("acme/pricey", "Acme Pricey", 10, 50), mk("acme/notools", "No Tools", 0.1, 0.1, false)];

describe("plan model picker", () => {
  it("renders the plan's models with best-for, prices, DEFAULT and a Show more models link", () => {
    const html = renderToStaticMarkup(<PlanModelList catalog={catalogFor("free")} selectedModel={defaultModelForPlan("free")} onSelect={() => undefined} />);
    // Eleven on free: the ten picks plus DeepSeek V4.1 Flash (owner, 2026-12-29).
    expect((html.match(/data-model=/g) ?? []).length).toBe(11);
    expect(html).toContain("GLM 5.3 Flash");
    expect(html).toContain("DEFAULT");
    expect(html).toContain("Best for:");
    expect(html).toContain("Show more models");
    expect(html).toContain("free plan");
  });
  it("shows each plan its own ten", () => {
    for (const plan of ["growth", "business", "enterprise"]) {
      const html = renderToStaticMarkup(<PlanModelList catalog={catalogFor(plan)} selectedModel="" onSelect={() => undefined} />);
      expect((html.match(/data-model=/g) ?? []).length).toBe(10);
    }
  });
  it("ModelSelector keeps its built-in list without a catalog (collapsed menu renders the label)", () => {
    const html = renderToStaticMarkup(<ModelSelector model="openrouter/z-ai/glm-5.3-flash" reasoningLevel={null} onChange={() => undefined} catalog={catalogFor("free")} />);
    expect(html).toContain("GLM 5.3 Flash");
    expect(modelLabel("openrouter/z-ai/glm-5.3-flash")).toBe("GLM 5.3 Flash");
  });
});

describe("show more models dialog", () => {
  it("lists the full catalog and gates selection by plan", () => {
    const free = renderToStaticMarkup(<ShowMoreModelsDialog catalog={catalogFor("free")} selectedModel="" onSelect={() => undefined} onClose={() => undefined} />);
    expect(free).toContain('role="dialog"');
    expect(free).toContain("Acme Cheap X");
    expect(free).toContain("Upgrade to choose from the full OpenRouter catalog");
    const growth = renderToStaticMarkup(<ShowMoreModelsDialog catalog={catalogFor("growth")} selectedModel="" onSelect={() => undefined} onClose={() => undefined} />);
    expect(growth).toContain(">Select<");
    expect(growth).toContain("ceiling");
  });
  it("searches by name or id and flags models without tool support", () => {
    expect(searchCatalogModels(full, "glm").map((m) => m.id)).toEqual(["z-ai/glm-5.3-flash"]);
    expect(searchCatalogModels(full, "ACME/").length).toBe(3);
    expect(accessForCatalogModel("enterprise", full[3]!).allowed).toBe(false);
    expect(accessForCatalogModel("enterprise", full[2]!).allowed).toBe(true);
    expect(accessForCatalogModel("growth", full[2]!)).toMatchObject({ allowed: false, upgradeTo: "business" });
  });
});
