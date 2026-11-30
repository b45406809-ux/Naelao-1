import { describe, expect, it } from "vitest";
import { instantiateBlueprint } from "./blueprint.js";
import { projectTemplateAsBlueprintProject, type ProjectTemplate } from "./project-templates.js";
import { validateTemplateStt } from "./template-stt.js";
import type { SpaceBlueprint } from "./types.js";

const bp = (stt?: unknown, projectStt?: unknown): SpaceBlueprint => ({ id: "bp_stt", schemaVersion: "2.0", metadata: {}, templateCategory: "general",
  ...(stt !== undefined ? { stt: stt as never } : {}),
  projects: [{ id: "p1", name: "Notes", kind: "DualPane", templateMode: "cowork_studio", viewports: {}, systemPrompt: "x", initialTasks: [], starterFiles: [],
    ...(projectStt !== undefined ? { stt: projectStt as never } : {}) }], requiredExtensions: [], requiredCredentials: [] });

describe("template stt.defaultModel", () => {
  it("accepts any id from the full OpenRouter STT list, even one a low plan cannot use", () => {
    expect(validateTemplateStt({ defaultModel: "x-ai/grok-stt-2.0" })).toEqual({ defaultModel: "x-ai/grok-stt-2.0" });
    expect(validateTemplateStt({ defaultModel: "assemblyai/universal-3-6-pro" })).toEqual({ defaultModel: "assemblyai/universal-3-6-pro" });
  });
  it("rejects unknown ids, bare grok-stt, extra keys and non-objects", () => {
    expect(() => validateTemplateStt({ defaultModel: "x-ai/grok-stt" })).toThrow("template_stt_model_unknown");
    expect(() => validateTemplateStt({ defaultModel: "openrouter/x-ai/grok-stt-2.0" })).toThrow("template_stt_model_unknown");
    for (const value of [null, [], "x", { defaultModel: "x-ai/grok-stt-2.0", extra: 1 }]) expect(() => validateTemplateStt(value)).toThrow("template_stt_invalid");
  });
  it("is validated on the Space and on each Project by instantiateBlueprint", () => {
    expect(instantiateBlueprint(bp({ defaultModel: "x-ai/grok-stt-2.0" }, { defaultModel: "openai/whisper-large-v3" }), "space-1").projects[0]!.stt).toEqual({ defaultModel: "openai/whisper-large-v3" });
    expect(() => instantiateBlueprint(bp({ defaultModel: "nope/model" }), "space-1")).toThrow("template_stt_model_unknown");
    expect(() => instantiateBlueprint(bp(undefined, { defaultModel: "nope/model" }), "space-1")).toThrow("template_stt_model_unknown");
  });
  it("Project templates carry stt into the blueprint project and validate it", () => {
    const template = { id: "t", name: "T", kind: "DualPane", canvasLayout: "DualPane.Document", templateMode: "cowork_studio", viewport: {}, agentName: "a", systemPrompt: "s", tasks: [], starterFiles: [], stt: { defaultModel: "qwen/qwen3-asr-0.6b" } } as unknown as ProjectTemplate;
    expect(projectTemplateAsBlueprintProject(template).stt).toEqual({ defaultModel: "qwen/qwen3-asr-0.6b" });
    expect(() => projectTemplateAsBlueprintProject({ ...template, stt: { defaultModel: "bad" } })).toThrow("template_stt_model_unknown");
  });
});
