import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite";
import type { SpaceBlueprint } from "@naelao/agent-sdk";
import { applyTemplateStt, attachBlueprintStt, evaluateTemplateStt } from "./template-stt.js";

const blueprint = (stt?: string, projectStt?: string): SpaceBlueprint => ({ id: "bp", schemaVersion: "2.0", metadata: {}, templateCategory: "general",
  ...(stt ? { stt: { defaultModel: stt } } : {}),
  projects: [{ id: "p1", name: "Notes", kind: "DualPane", templateMode: "cowork_studio", viewports: {}, systemPrompt: "x", initialTasks: [], starterFiles: [], ...(projectStt ? { stt: { defaultModel: projectStt } } : {}) }],
  requiredExtensions: [], requiredCredentials: [] } as unknown as SpaceBlueprint);
const db = (config = "{}") => {
  const d1 = createFakeD1(["CREATE TABLE spaces(id TEXT PRIMARY KEY, tenant_id TEXT, config_json TEXT, updated_at TEXT)"]);
  d1.db.prepare("INSERT INTO spaces VALUES('sp','t1',?,'')").run(config);
  return d1;
};
const stored = (d1: ReturnType<typeof db>) => JSON.parse((d1.db.prepare("SELECT config_json FROM spaces").get() as { config_json: string }).config_json).productConfig.modelConfig;

describe("template STT export", () => {
  it("attaches Space and per-Project defaults, refusing unknown models and Projects", () => {
    const out = attachBlueprintStt(blueprint(), { defaultModel: "openai/whisper-large-v3-turbo" }, { p1: { defaultModel: "qwen/qwen3-asr-0.6b" } });
    expect(out.stt).toEqual({ defaultModel: "openai/whisper-large-v3-turbo" });
    expect(out.projects[0]!.stt).toEqual({ defaultModel: "qwen/qwen3-asr-0.6b" });
    expect(() => attachBlueprintStt(blueprint(), { defaultModel: "openai/not-a-model" }, undefined)).toThrow("template_stt_model_unknown");
    expect(() => attachBlueprintStt(blueprint(), undefined, { nope: { defaultModel: "openai/whisper-large-v3-turbo" } })).toThrow("template_stt_project_unknown");
    expect(() => attachBlueprintStt(blueprint(), "x", undefined)).toThrow("template_stt_invalid");
  });
});

describe("template STT activation", () => {
  it("applies an allowed model, and falls back to the plan default with the reason when the plan lacks it", () => {
    expect(evaluateTemplateStt(blueprint("openai/whisper-large-v3-turbo", "deepgram/nova-3"), "free")).toEqual([
      { scope: "space", project_id: null, project_index: null, requested: "openai/whisper-large-v3-turbo", applied: "openai/whisper-large-v3-turbo", status: "applied", reason: null },
      { scope: "project", project_id: "p1", project_index: 0, requested: "deepgram/nova-3", applied: "openai/whisper-large-v3-turbo", status: "fallback", reason: "not_in_plan" },
    ]);
    expect(evaluateTemplateStt(blueprint("deepgram/nova-3"), "business")[0]).toMatchObject({ applied: "deepgram/nova-3", status: "applied" });
    expect(evaluateTemplateStt(blueprint(), "free")).toEqual([]);
  });
  it("stores the Space default and Project defaults on the Space config, keeping other settings", async () => {
    const d1 = db(JSON.stringify({ productConfig: { modelConfig: { model: "openrouter/z-ai/glm-5.3-flash", useOwnOpenRouterKey: true } } }));
    const decisions = evaluateTemplateStt(blueprint("qwen/qwen3-asr-0.6b", "deepgram/nova-3"), "free");
    const results = await applyTemplateStt(d1 as never, "t1", "sp", decisions, ["real-project-id"]);
    expect(results.map((r) => r.stored)).toEqual([true, true]);
    expect(stored(d1)).toEqual({ model: "openrouter/z-ai/glm-5.3-flash", useOwnOpenRouterKey: true, sttModel: "qwen/qwen3-asr-0.6b", projectSttModels: { "real-project-id": "openai/whisper-large-v3-turbo" } });
  });
  it("never overwrites an owner's explicit Space choice", async () => {
    const d1 = db(JSON.stringify({ productConfig: { modelConfig: { sttModel: "openai/whisper-large-v3-turbo" } } }));
    const results = await applyTemplateStt(d1 as never, "t1", "sp", evaluateTemplateStt(blueprint("qwen/qwen3-asr-0.6b"), "free"), []);
    expect(results[0]).toMatchObject({ stored: false, kept_existing: true });
    expect(stored(d1).sttModel).toBe("openai/whisper-large-v3-turbo");
  });
  it("a missing Space stores nothing and reports it", async () => {
    const results = await applyTemplateStt(db() as never, "t1", "other-space", evaluateTemplateStt(blueprint("openai/whisper-large-v3-turbo"), "free"), []);
    expect(results[0]!.stored).toBe(false);
  });
});
